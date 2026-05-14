import './style.css'

// --- 1. 定数・API設定 ---
const BOOK_API_URL = 'https://api.openbd.jp/v1/get?isbn=';

// --- 2. 状態管理 (State) ---
const state = {
  isLoggedIn: false,
  searchQuery: '',
  currentView: 'home',
  books: [
    { 
      id: '001', 
      title: 'ゼロからわかる Python 入門', 
      subtitle: 'プログラミングの基礎から実践まで',
      author: '株式会社ビープラウド',
      price: 800, 
      hasMarking: false, 
      status: 'in-stock', 
      seller: 'User123' 
    },
    { 
      id: '002', 
      title: '統計学入門 (基礎統計学I)', 
      subtitle: '東京大学出版会',
      author: '東京大学教養学部統計学教室',
      price: 1200, 
      hasMarking: true, 
      status: 'in-stock', 
      seller: 'User456' 
    }
  ],
  user: {
    id: '',
    name: '',
    email: '',
    picture: '',
    paypayId: '',
  }
};

// --- 3. ユーティリティ ---
const saveState = () => localStorage.setItem('campus_bookshelf_state', JSON.stringify(state));
const loadState = () => {
  const saved = localStorage.getItem('campus_bookshelf_state');
  if (saved) {
    const parsed = JSON.parse(saved);
    Object.assign(state, parsed);
  }
};

const showToast = (message, isUrgent = false) => {
  const toast = document.createElement('div');
  toast.className = 'toast';
  if (isUrgent) toast.style.background = 'var(--secondary)';
  toast.innerHTML = isUrgent ? `<i class="ph-bell-ringing"></i> ${message}` : message;
  document.body.appendChild(toast);
  setTimeout(() => toast.remove(), 4000);
};

// --- 4. 認証処理 (Google Login) ---
window.handleCredentialResponse = (response) => {
  try {
    const base64Url = response.credential.split('.')[1];
    const base64 = base64Url.replace(/-/g, '+').replace(/_/g, '/');
    const jsonPayload = decodeURIComponent(atob(base64).split('').map(c => 
      '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2)
    ).join(''));

    const userData = JSON.parse(jsonPayload);
    state.isLoggedIn = true;
    state.user = {
      id: userData.sub,
      name: userData.name,
      email: userData.email,
      picture: userData.picture,
      paypayId: state.user.paypayId || ''
    };
    
    document.getElementById('login-screen').style.display = 'none';
    saveState();
    
    // ログイン後、もともと開こうとしていた画面を再描画
    if (state.currentView === 'sell') renderSell();
    else if (state.currentView === 'profile') renderProfile();
    else renderHome();
    
    showToast(`${state.user.name}さん、こんにちは！`);
  } catch (e) {
    showToast("ログインに失敗しました。");
  }
};

const checkLogin = () => {
  if (!state.isLoggedIn) {
    document.getElementById('login-screen').style.display = 'flex';
    return false;
  }
  return true;
};

window.handleLogout = () => {
  state.isLoggedIn = false;
  saveState();
  location.reload();
};

// --- 5. 画面描画 (Rendering) ---

const renderHome = () => {
  state.currentView = 'home';
  const main = document.getElementById('main-content');
  
  // 検索実行時のフィルタリング
  const filtered = state.books.filter(b => {
    if (b.status !== 'in-stock') return false;
    const q = state.searchQuery.toLowerCase();
    if (!q) return true; // 検索ワードがなければ全表示
    return b.title.toLowerCase().includes(q) || (b.author && b.author.toLowerCase().includes(q)) || b.id.includes(q);
  });

  main.innerHTML = `
    <div class="header">
      <div class="logo-container">
        <div class="logo-icon">B</div>
        <h1 class="logo-text">Campus<span>Bookshelf</span></h1>
      </div>
      
      <!-- 検索バーの改善: 背景色と枠線を追加 -->
      <div class="search-container">
        <div class="search-input-wrapper">
          <i class="ph-magnifying-glass"></i>
          <input type="text" id="search-input-field" class="form-input search-field" placeholder="タイトル、著者、Noを入力..." value="${state.searchQuery}">
        </div>
        <button id="search-trigger" class="btn btn-primary search-btn">検索</button>
      </div>
    </div>

    <div class="animate-fade-in">
      ${filtered.length > 0 ? filtered.map(book => `
        <div class="card book-card">
          <div style="display: flex; justify-content: space-between; align-items: flex-start; gap: 12px;">
            <div style="flex: 1;">
              <span class="serial-number">シールNo.${book.id}</span>
              <h3 style="margin-top: 10px; font-size: 1.05rem; font-weight: 800; line-height: 1.4;">${book.title}</h3>
              ${book.subtitle ? `<p style="font-size: 0.75rem; color: var(--text-muted); margin-top: 2px;">${book.subtitle}</p>` : ''}
              <p style="font-size: 0.8rem; font-weight: 600; color: var(--primary); margin-top: 8px;">${book.author || '著者不明'}</p>
              <div style="margin-top: 10px;">
                <span class="badge ${book.hasMarking ? 'badge-warning' : 'badge-success'}">${book.hasMarking ? '書き込みあり' : '書き込みなし'}</span>
              </div>
            </div>
            <div class="price-tag"><span>¥</span>${book.price}</div>
          </div>
          <div style="margin-top: 20px; padding-top: 16px; border-top: 1px solid #f1f5f9;">
            <label class="checkbox-container">
              <input type="checkbox" id="confirm-${book.id}">
              <div class="checkmark"></div>
              <span style="font-size: 0.75rem; color: var(--text-muted); font-weight: 600;">実物を確認しました。内容に納得して購入します。</span>
            </label>
            <button class="btn btn-primary" style="margin-top: 16px; background: #ff0033;" onclick="handlePurchase('${book.id}')">
              <i class="ph-wallet"></i> PayPayで支払う
            </button>
          </div>
        </div>
      `).join('') : '<p style="text-align: center; padding: 40px; color: var(--text-muted);">本が見つかりませんでした</p>'}
    </div>
  `;

  // 検索ボタンクリックで検索実行
  document.getElementById('search-trigger').onclick = () => {
    state.searchQuery = document.getElementById('search-input-field').value;
    renderHome();
  };
  
  // Enterキーでも検索実行
  document.getElementById('search-input-field').onkeypress = (e) => {
    if (e.key === 'Enter') {
      state.searchQuery = e.target.value;
      renderHome();
    }
  };
};

// --- 利益計算の共通関数 ---
const calculateProfit = (price) => {
  if (price <= 1000) {
    return Math.floor(price / 2); // 1000円以下は50%
  } else {
    return price - 500; // 1000円超は一律500円引き
  }
};

const renderSell = () => {
  if (!state.isLoggedIn) {
    renderLoginRequired("出品するには、大学のアカウントでログインしてください。");
    return;
  }
  state.currentView = 'sell';
  const main = document.getElementById('main-content');
  main.innerHTML = `
    <div class="header">
      <h2 style="font-weight: 800;">本を出品する</h2>
      <p style="font-size: 0.8rem; color: var(--text-muted);">バーコードをスキャンして登録</p>
    </div>
    <div class="card animate-fade-in" style="padding-bottom: 40px;">
      <div style="margin-bottom: 24px;">
        <label class="form-label">ISBNスキャン</label>
        <div id="reader" style="width: 100%; border-radius: 20px; overflow: hidden; background: #000; margin-bottom: 12px; position: relative;">
          <div style="position: absolute; top: 10px; width: 100%; text-align: center; color: white; background: rgba(0,0,0,0.4); font-size: 0.7rem; padding: 4px; z-index: 10;">上側のバーコード(978...)を枠内に</div>
        </div>
        <div style="display: flex; gap: 10px;">
          <button id="start-scan" class="btn btn-primary" onclick="startScanner()"><i class="ph-camera"></i> スキャン開始</button>
          <button id="stop-scan" class="btn btn-secondary" onclick="stopScanner()" style="display: none;">停止</button>
        </div>
      </div>
      <div class="form-group"><label class="form-label">タイトル</label><input type="text" id="title-input" class="form-input" placeholder="タイトルを入力"></div>
      <div class="form-group"><label class="form-label">著者（任意）</label><input type="text" id="author-input" class="form-input" placeholder="著者名を入力"></div>
      <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 16px; margin-bottom: 20px;">
        <div>
          <label class="form-label">シール番号</label>
          <input type="number" id="id-input" class="form-input" placeholder="例: 125" min="1">
        </div>
        <div>
          <label class="form-label">販売価格 (¥)</label>
          <input type="number" id="price-input" class="form-input" placeholder="最低100〜" min="100">
          <div id="profit-preview" style="font-size: 0.7rem; margin-top: 4px; color: var(--primary); font-weight: 700;">あなたの受取額: ¥0</div>
        </div>
      </div>
      <div class="form-group" style="margin-bottom: 24px;">
        <label class="form-label">書き込み</label>
        <div style="display: flex; gap: 10px;">
          <button class="btn btn-secondary" id="marking-no" onclick="setMarking(false)" style="background: #dcfce7;">なし</button>
          <button class="btn btn-secondary" id="marking-yes" onclick="setMarking(true)">あり</button>
        </div>
      </div>

      <div style="margin-bottom: 24px; padding: 16px; background: #f1f5f9; border-radius: 16px;">
        <label class="checkbox-container">
          <input type="checkbox" id="sticker-confirmed">
          <div class="checkmark"></div>
          <span style="font-size: 0.8rem; font-weight: 800; color: var(--text-dark);">シールを本に貼りました</span>
        </label>
      </div>
      
      <p style="font-size: 0.65rem; color: var(--text-muted); text-align: center; margin-bottom: 12px;">※1000円以下は手数料50%、以上は一律500円</p>
      <button class="btn btn-primary" onclick="showSellConfirmation()" style="background: var(--secondary);"><i class="ph-check-circle"></i> 出品する</button>
    </div>

    <!-- カスタム確認モーダル -->
    <div id="sell-confirm-modal" class="login-overlay" style="display: none; align-items: center; justify-content: center; z-index: 2000; background: rgba(0,0,0,0.6);">
      <div class="card animate-fade-in" style="width: 90%; max-width: 360px; padding: 32px 24px; margin: 0; text-align: center;">
        <div class="logo-icon-large" style="width: 56px; height: 56px; font-size: 1.5rem; background: var(--secondary);">!</div>
        <h3 style="font-weight: 800; margin-bottom: 16px;">重要：免責事項</h3>
        <p style="font-size: 0.8rem; line-height: 1.6; color: var(--text-dark); text-align: left; background: #fff5f5; padding: 16px; border-radius: 12px; margin-bottom: 24px; border: 1px solid #feb2b2;">
          本サービスでの紛失・盗難・破損について、運営側は一切の責任を負いません。また、棚に本を置いた時点で上記に同意したものとみなします。
        </p>
        <div id="confirm-profit-summary" style="margin-bottom: 24px; font-weight: 800; font-size: 0.9rem;"></div>
        
        <div style="display: flex; flex-direction: column; gap: 12px;">
          <button class="btn btn-primary" onclick="handleFinalListBook()" style="background: var(--secondary);">同意して出品を完了する</button>
          <button class="btn btn-secondary" onclick="hideSellConfirmation()">キャンセル</button>
        </div>
      </div>
    </div>
  `;

  // 価格入力時に利益を計算
  document.getElementById('price-input').oninput = (e) => {
    const price = parseInt(e.target.value) || 0;
    const profit = calculateProfit(price);
    document.getElementById('profit-preview').textContent = `あなたの受取額: ¥${profit}`;
  };
};

window.showSellConfirmation = () => {
  // バリデーション
  const idInput = document.getElementById('id-input').value;
  const title = document.getElementById('title-input').value;
  const author = document.getElementById('author-input').value;
  const priceInput = document.getElementById('price-input').value;
  const price = parseInt(priceInput);
  const stickerConfirmed = document.getElementById('sticker-confirmed').checked;

  if (!idInput || !title || !priceInput) return showToast('必須項目（シール番号、タイトル、価格）を入力してください');
  if (price < 100) return showToast('価格は100円以上に設定してください');
  if (price < 0 || parseInt(idInput) < 0) return showToast('マイナスの値は入力できません');
  if (!stickerConfirmed) return showToast('「シールを本に貼りました」にチェックしてください');
  
  if (!state.user.paypayId) {
    showToast('先にマイページでPayPay IDを登録してください');
    setActiveNav('btn-profile');
    renderProfile();
    return;
  }

  const profit = calculateProfit(price);
  document.getElementById('confirm-profit-summary').innerHTML = `
    <span style="color: var(--text-muted); font-weight: 400;">販売価格: ¥${price}</span><br>
    <span style="color: var(--secondary);">あなたの受取額: ¥${profit}</span>
  `;
  document.getElementById('sell-confirm-modal').style.display = 'flex';
};

window.hideSellConfirmation = () => {
  document.getElementById('sell-confirm-modal').style.display = 'none';
};

window.handleFinalListBook = () => {
  const idInput = document.getElementById('id-input').value;
  const title = document.getElementById('title-input').value;
  const author = document.getElementById('author-input').value;
  const price = parseInt(document.getElementById('price-input').value);

  state.books.unshift({
    id: idInput.padStart(3, '0'),
    title,
    author,
    price: price,
    hasMarking: currentMarking,
    status: 'in-stock',
    seller: state.user.id
  });
  saveState();
  hideSellConfirmation();
  showToast('出品完了！棚に本を置いてください。');
  setActiveNav('btn-home');
  renderHome();
};

const renderProfile = () => {
  if (!state.isLoggedIn) {
    renderLoginRequired("売上管理やアカウント情報の確認にはログインが必要です。");
    return;
  }
  state.currentView = 'profile';
  const mySold = state.books.filter(b => b.seller === state.user.id && b.status === 'sold');
  const totalProfit = mySold.reduce((sum, b) => sum + calculateProfit(b.price), 0);
  const myPurchases = state.books.filter(b => b.buyer === state.user.id);

  const main = document.getElementById('main-content');
  main.innerHTML = `
    <div class="header" style="display: flex; align-items: center; gap: 16px;">
      <img src="${state.user.picture}" style="width: 60px; height: 60px; border-radius: 50%; border: 2px solid white; box-shadow: var(--shadow-sm);">
      <div><h2 style="font-weight: 800; margin: 0;">${state.user.name}</h2><p style="font-size: 0.8rem; color: var(--text-muted);">${state.user.email}</p></div>
    </div>
    
    <div class="stat-grid">
      <div class="stat-card"><div class="stat-label">受取可能利益</div><div class="stat-value">¥${totalProfit}</div></div>
      <div class="stat-card"><div class="stat-label">売却済み</div><div class="stat-value" style="color: var(--secondary);">${mySold.length}冊</div></div>
    </div>

    <div class="card" style="margin-bottom: 12px;">
      <h3 style="font-size: 0.9rem; margin-bottom: 12px;">受取用PayPay ID (必須)</h3>
      <p style="font-size: 0.7rem; color: var(--text-muted); margin-bottom: 8px;">IDを登録しないと出品できません</p>
      <input type="text" id="paypay-id" class="form-input" placeholder="PayPay IDを入力" value="${state.user.paypayId}">
      <button class="btn btn-secondary" style="margin-top: 10px;" onclick="savePayPayId()">保存する</button>
    </div>

    <div style="padding: 0 20px;">
      <div style="margin-bottom: 24px;">
        <h3 style="font-size: 0.9rem; margin-bottom: 12px; display: flex; justify-content: space-between;">売却履歴 <span style="font-size: 0.7rem; font-weight: 400;">(利益確定分)</span></h3>
        ${mySold.map(b => `
          <div style="background: white; padding: 12px; border-radius: 12px; margin-bottom: 8px; border: 1px solid #e2e8f0;">
            <div style="font-size: 0.8rem; font-weight: 800;">${b.title}</div>
            <div style="display: flex; justify-content: space-between; align-items: center; margin-top: 4px;">
              <span style="font-size: 0.7rem; color: var(--text-muted);">販売: ¥${b.price}</span>
              <span style="font-size: 0.8rem; font-weight: 800; color: var(--secondary);">利益: ¥${calculateProfit(b.price)}</span>
            </div>
          </div>
        `).join('') || '<p style="font-size: 0.7rem; color: var(--text-muted); text-align: center;">売却済みの本はありません</p>'}
      </div>

      <div style="margin-bottom: 24px;">
        <h3 style="font-size: 0.9rem; margin-bottom: 12px; display: flex; justify-content: space-between;">購入履歴 <span style="font-size: 0.7rem; font-weight: 400;">(${myPurchases.length}冊)</span></h3>
        ${myPurchases.map(b => `
          <div style="background: #f8fafc; padding: 12px; border-radius: 12px; margin-bottom: 8px; border: 1px solid #e2e8f0;">
            <div style="font-size: 0.8rem; font-weight: 800;">${b.title}</div>
            <div style="font-size: 0.7rem; color: var(--text-muted);">購入金額: ¥${b.price}</div>
          </div>
        `).join('') || '<p style="font-size: 0.7rem; color: var(--text-muted); text-align: center;">まだ購入した本はありません</p>'}
      </div>

      <div style="margin-bottom: 40px;">
        <h3 style="font-size: 0.9rem; margin-bottom: 12px; display: flex; justify-content: space-between;">出品中の商品</h3>
        ${state.books.filter(b => b.seller === state.user.id && b.status === 'in-stock').map(b => `
          <div style="background: white; padding: 12px; border-radius: 12px; margin-bottom: 8px; border: 1px solid #e2e8f0;">
            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 4px;">
              <span class="serial-number">シールNo.${b.id}</span>
              <span class="badge badge-success">出品中</span>
            </div>
            <div style="font-size: 0.8rem; font-weight: 700;">${b.title}</div>
            <div style="font-size: 0.7rem; color: var(--text-muted);">価格: ¥${b.price} / 利益: ¥${calculateProfit(b.price)}</div>
          </div>
        `).join('') || '<p style="font-size: 0.7rem; color: var(--text-muted); text-align: center;">現在出品中の本はありません</p>'}
      </div>
    </div>

    <button class="btn btn-secondary" onclick="handleLogout()" style="margin: 0 20px 40px; width: calc(100% - 40px); background: #fee2e2; color: #991b1b; border: none;">ログアウト</button>
  `;
};

// --- 6. アクション ---
window.handlePurchase = (id) => {
  if (!document.getElementById(`confirm-${id}`).checked) return showToast('「実物を確認しました」にチェックをしてください');
  
  const book = state.books.find(b => b.id === id);
  if (book) {
    book.status = 'sold';
    book.buyer = state.user.id || 'guest-user';
    saveState();
  }

  showToast('PayPayを起動します...');
  setTimeout(() => window.location.href = "https://paypay.ne.jp/", 1000);
};

window.handleListBook = () => {
  if (!state.user.paypayId) {
    showToast('先にマイページでPayPay IDを登録してください');
    setActiveNav('btn-profile');
    renderProfile();
    return;
  }

  const idInput = document.getElementById('id-input').value;
  const title = document.getElementById('title-input').value;
  const author = document.getElementById('author-input').value;
  const priceInput = document.getElementById('price-input').value;
  const price = parseInt(priceInput);

  if (!idInput || !title || !author || !priceInput) return showToast('必須項目を入力してください');
  if (price < 100) return showToast('価格は100円以上に設定してください');

  const profit = calculateProfit(price);
  const msg = `【出品の最終確認】\n\n・紛失/盗難等の責任は負いません\n・あなたの受取額: ¥${profit}\n\nよろしいですか？`;
  
  if (window.confirm(msg)) {
    state.books.unshift({
      id: idInput.padStart(3, '0'),
      title,
      author,
      price: price,
      hasMarking: currentMarking,
      status: 'in-stock',
      seller: state.user.id
    });
    saveState();
    showToast('出品完了！棚に本を置いてください。');
    setActiveNav('btn-home');
    renderHome();
  }
};

let currentMarking = false;
window.setMarking = (val) => {
  currentMarking = val;
  document.getElementById('marking-no').style.background = val ? 'white' : '#dcfce7';
  document.getElementById('marking-yes').style.background = val ? '#fee2e2' : 'white';
};

window.simulateSale = () => {
  showToast("【速報】あなたの商品(No.001)が売れました！", true);
  if (state.books[0]) {
    state.books[0].status = 'sold';
    state.books[0].seller = state.user.id;
    saveState();
  }
  setTimeout(() => renderProfile(), 1000);
};

window.savePayPayId = () => {
  state.user.paypayId = document.getElementById('paypay-id').value;
  saveState();
  showToast('PayPay IDを保存しました');
};

// --- 7. スキャナー ---
let scanner;
window.startScanner = () => {
  scanner = new Html5Qrcode("reader");
  document.getElementById('start-scan').style.display = 'none';
  document.getElementById('stop-scan').style.display = 'inline-flex';
  scanner.start({ facingMode: "environment" }, { fps: 10, qrbox: 250 }, (text) => {
    stopScanner();
    fetchBookInfo(text);
  }).catch(() => showToast("カメラを起動できません"));
};
window.stopScanner = () => {
  if (scanner) scanner.stop().then(() => {
    document.getElementById('start-scan').style.display = 'inline-flex';
    document.getElementById('stop-scan').style.display = 'none';
  });
};
const fetchBookInfo = async (isbn) => {
  showToast("検索中...");
  try {
    const res = await fetch(BOOK_API_URL + isbn);
    const data = await res.json();
    if (data && data[0]) {
      const s = data[0].summary;
      document.getElementById('title-input').value = s.title;
      document.getElementById('author-input').value = s.author;
      showToast("取得完了！");
    } else showToast("見つかりませんでした。手入力してください。");
  } catch (e) { showToast("APIエラー"); }
};

// --- 8. ナビゲーション ---
const setActiveNav = (id) => {
  document.querySelectorAll('.nav-btn').forEach(b => b.classList.remove('active'));
  document.getElementById(id).classList.add('active');
};
document.getElementById('btn-home').onclick = () => { setActiveNav('btn-home'); renderHome(); };
document.getElementById('btn-sell').onclick = () => { setActiveNav('btn-sell'); renderSell(); };
document.getElementById('btn-profile').onclick = () => { setActiveNav('btn-profile'); renderProfile(); };

// --- 初期化 ---
window.addEventListener('DOMContentLoaded', () => {
  try {
    loadState();
    
    // 起動時は常にホーム（在庫一覧）を表示
    const main = document.getElementById('main-content');
    if (main) main.innerHTML = ''; 
    
    // ログイン画面は最初隠しておく
    document.getElementById('login-screen').style.display = 'none';
    
    renderHome();
    setActiveNav('btn-home');
  } catch (e) {
    console.error("Initialization Error:", e);
    renderHome();
  }
});

// ログインが必要な画面を表示する共通関数
const renderLoginRequired = (message) => {
  const main = document.getElementById('main-content');
  main.innerHTML = `
    <div class="animate-fade-in" style="text-align: center; padding: 60px 24px;">
      <div class="logo-icon-large" style="width: 64px; height: 64px; font-size: 2rem;">B</div>
      <h2 style="font-weight: 800; margin-bottom: 12px;">ログインが必要です</h2>
      <p style="color: var(--text-muted); font-size: 0.9rem; margin-bottom: 32px;">${message}</p>
      
      <div id="google-btn-container" style="display: flex; justify-content: center; margin-bottom: 24px;">
        <!-- GoogleボタンはHTMLにあるものを利用するため、ここでは案内のみ -->
        <p style="font-size: 0.8rem; background: #f1f5f9; padding: 12px; border-radius: 12px; color: var(--primary); font-weight: 700;">
          下の「Googleでログイン」ボタンを押してください
        </p>
      </div>
    </div>
  `;
  // 共通のログイン画面（オーバーレイ）を表示
  document.getElementById('login-screen').style.display = 'flex';
};
