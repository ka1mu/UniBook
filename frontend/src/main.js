import './style.css'

// --- 1. 定数・API設定 ---
const BOOK_API_URL = 'https://api.openbd.jp/v1/get?isbn=';

// --- Supabase 初期化 ---
let supabase = null;
try {
  const envUrl = import.meta.env.VITE_SUPABASE_URL || '';
  const supabaseUrl = envUrl.replace(/\/rest\/v1\/?$/, ''); // URL末尾の不要なパスを削除
  const supabaseKey = import.meta.env.VITE_SUPABASE_ANON_KEY || '';

  if (!supabaseUrl || !supabaseKey) {
    alert("エラー: .env のキーが読み込まれていません！\nサーバー(npm run dev)を再起動して、画面をリロードしてください。");
  } else if (window.supabase) {
    supabase = window.supabase.createClient(supabaseUrl, supabaseKey);
  }
} catch (e) {
  console.error("Supabase初期化エラー:", e);
}

import { AppConfig } from './config.js';

// --- 1.5. GPS設定 (接近検知) ---
const ENABLE_GPS_CHECK = AppConfig.ENABLE_GPS_CHECK;

let latKey, lngKey;
if (AppConfig.ACTIVE_LOCATION === 'home') {
  latKey = import.meta.env.VITE_HOME_LAT;
  lngKey = import.meta.env.VITE_HOME_LNG;
} else {
  latKey = import.meta.env.VITE_OOKAYAMA_LAT;
  lngKey = import.meta.env.VITE_OOKAYAMA_LNG;
}

const LOCKER_COORDINATES = {
  lat: parseFloat(latKey || '35.6048'),
  lng: parseFloat(lngKey || '139.6837')
};
const ALLOWED_DISTANCE_METERS = AppConfig.ALLOWED_DISTANCE_METERS;

const calculateDistance = (lat1, lon1, lat2, lon2) => {
  const R = 6371e3; // Earth radius in meters
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLon = (lon2 - lon1) * rad;
  const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * rad) * Math.cos(lat2 * rad) *
    Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
};

window.verifyLocation = () => {
  return new Promise((resolve, reject) => {
    if (!ENABLE_GPS_CHECK) return resolve(true);

    if (!navigator.geolocation) {
      showToast("お使いのブラウザは位置情報に対応していません");
      return reject(new Error("Geolocation not supported"));
    }

    showToast("ロッカーとの距離を確認しています...");
    navigator.geolocation.getCurrentPosition(
      (position) => {
        const userLat = position.coords.latitude;
        const userLng = position.coords.longitude;
        const distance = calculateDistance(userLat, userLng, LOCKER_COORDINATES.lat, LOCKER_COORDINATES.lng);

        if (distance <= ALLOWED_DISTANCE_METERS) {
          resolve(true);
        } else {
          showToast(`ロッカーに近づいてください (現在約 ${Math.round(distance)}m 離れています)`);
          reject(new Error("Too far"));
        }
      },
      (error) => {
        let msg = "位置情報の取得に失敗しました";
        if (error.code === error.PERMISSION_DENIED) msg = "ブラウザの位置情報アクセスを許可してください";
        showToast(msg);
        reject(error);
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
    );
  });
};

// --- 2. 状態管理 (State) ---
const state = {
  isLoggedIn: false,
  searchQuery: '',
  currentView: 'home',
  books: [],
  isLockerOpen: false,
  user: {
    id: '',
    name: '',
    email: '',
    picture: '',
    paypayId: '',
  }
};

// --- 3. ユーティリティ ---
const saveState = () => localStorage.setItem('unibook_state', JSON.stringify(state));
const loadState = () => {
  const saved = localStorage.getItem('unibook_state');
  if (saved) {
    const parsed = JSON.parse(saved);
    state.isLoggedIn = parsed.isLoggedIn;
    state.user = parsed.user || state.user;
    state.currentView = parsed.currentView || 'home';
    state.searchQuery = parsed.searchQuery || '';
  }
};

window.fetchBooks = async () => {
  if (!supabase) return;
  try {
    const { data, error } = await supabase.from('books').select('*').order('created_at', { ascending: false });
    if (error) throw error;
    if (data) {
      const now = new Date().getTime();
      const expiredBookIds = [];
      state.books = data.map(b => {
        let status = b.status;
        let buyer = b.buyer;
        if (status === 'reserved' && b.reserved_at) {
          const reservedTime = new Date(b.reserved_at).getTime();
          if (now - reservedTime > 24 * 60 * 60 * 1000) { // 24 hours
            status = 'in-stock';
            buyer = null;
            expiredBookIds.push(b.id);
          }
        }
        return {
          id: b.id,
          title: b.title,
          author: b.author,
          price: b.price,
          hasMarking: b.has_marking,
          damage: b.damage,
          description: b.description,
          status: status,
          seller: b.seller,
          buyer: buyer,
          reservedAt: b.reserved_at
        };
      });

      if (expiredBookIds.length > 0) {
        expiredBookIds.forEach(async (id) => {
          await supabase.from('books').update({ status: 'in-stock', buyer: null, reserved_at: null }).eq('id', id);
        });
      }

      if (state.currentView === 'home') renderHome();
      else if (state.currentView === 'profile') renderProfile();
    }
  } catch (err) {
    console.error("fetchBooksエラー:", err);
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
    if (b.status !== 'in-stock' && b.status !== 'reserved') return false;
    const q = state.searchQuery.toLowerCase();
    if (!q) return true; // 検索ワードがなければ全表示
    return b.title.toLowerCase().includes(q) || (b.author && b.author.toLowerCase().includes(q)) || b.id.includes(q);
  });

  main.innerHTML = `
    <div class="header">
      <div class="logo-container">
        <div class="logo-icon">U</div>
        <h1 class="logo-text">Uni<span>Book</span></h1>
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

    <!-- ロッカー解錠状態バナーと解錠ボタンの切り替え -->
    ${state.isLockerOpen ? `
      <div class="animate-fade-in" style="margin: 0 20px 20px; padding: 18px 24px; background: rgba(16, 185, 129, 0.15); border: 2px solid var(--accent); border-radius: 20px; display: flex; align-items: center; justify-content: space-between; backdrop-filter: blur(8px); box-shadow: 0 8px 32px rgba(16, 185, 129, 0.1);">
        <div style="display: flex; align-items: center; gap: 10px; color: var(--accent); font-weight: 800; font-size: 0.9rem;">
          <div style="width: 32px; height: 32px; background: var(--accent); border-radius: 50%; display: flex; align-items: center; justify-content: center; color: white; font-size: 1rem; box-shadow: 0 4px 10px rgba(16, 185, 129, 0.2);">🔓</div>
          <span>ロッカーが解錠されています</span>
        </div>
        <button class="btn btn-secondary" onclick="lockLockerSilently()" style="width: auto; padding: 10px 18px; font-size: 0.75rem; background: var(--accent); color: white; border: none; font-weight: 800; border-radius: 12px; box-shadow: 0 4px 12px rgba(16, 185, 129, 0.3);">
          扉を閉めて施錠する
        </button>
      </div>
    ` : `
      <!-- ロッカー一括解錠ボタン (フローティング) -->
      <div style="position: sticky; top: 10px; z-index: 100; padding: 0 16px; margin-bottom: 20px;">
        <button class="btn btn-primary" onclick="handleOpenLockerForView()" style="width: 100%; height: 60px; font-size: 1rem; background: var(--primary); box-shadow: 0 4px 12px rgba(37, 99, 235, 0.3); border-radius: 16px;">
          <i class="ph-lock-open" style="font-size: 1.4rem; vertical-align: middle; margin-right: 8px;"></i>
          ロッカーを解錠して中身を確認する
        </button>
      </div>
    `}

    <div class="animate-fade-in">
      ${filtered.length > 0 ? filtered.map(book => `
        <div class="card book-card" style="${book.status === 'reserved' ? 'opacity: 0.7; position: relative; overflow: hidden;' : ''}">
          ${book.status === 'reserved' ? `<div style="position: absolute; top: 12px; right: -24px; background: var(--secondary); color: white; padding: 4px 32px; font-size: 0.8rem; font-weight: 800; transform: rotate(45deg); box-shadow: 0 4px 12px rgba(0,0,0,0.15); z-index: 10;">予約済み</div>` : ''}
          <div style="display: flex; justify-content: space-between; align-items: flex-start; gap: 12px;">
            <div style="flex: 1;">
              <span class="serial-number">シールNo.${book.id}</span>
              <h3 style="margin-top: 10px; font-size: 1.05rem; font-weight: 800; line-height: 1.4;">${book.title}</h3>
              ${book.subtitle ? `<p style="font-size: 0.75rem; color: var(--text-muted); margin-top: 2px;">${book.subtitle}</p>` : ''}
              <p style="font-size: 0.8rem; font-weight: 600; color: var(--primary); margin-top: 8px;">${book.author || '著者不明'}</p>
              <div style="margin-top: 10px; display: flex; flex-wrap: wrap; gap: 6px;">
                <span class="badge ${book.hasMarking === 'yes' || book.hasMarking === true ? 'badge-danger' : book.hasMarking === 'few' ? 'badge-warning' : 'badge-success'}">${book.hasMarking === 'yes' || book.hasMarking === true ? '書き込みあり' : book.hasMarking === 'few' ? '書き込みほとんどなし' : '書き込みなし'}</span>
                <span class="badge ${book.damage === 'yes' ? 'badge-danger' : book.damage === 'few' ? 'badge-warning' : 'badge-success'}">${book.damage === 'yes' ? '傷・汚れあり' : book.damage === 'few' ? '傷・汚れほとんどなし' : '傷・汚れなし'}</span>
              </div>
              ${book.description ? `<p style="font-size: 0.75rem; color: var(--text-dark); margin-top: 12px; background: #f8fafc; padding: 8px; border-radius: 8px; border: 1px solid #e2e8f0;">${book.description}</p>` : ''}
            </div>
            <div class="price-tag"><span>¥</span>${book.price}</div>
          </div>
          ${book.status === 'reserved' ? `
            <div style="margin-top: 20px; padding-top: 16px; border-top: 1px solid #f1f5f9; text-align: center;">
              <p style="color: var(--secondary); font-weight: 800; font-size: 0.9rem;">この本はすでに予約されています</p>
            </div>
          ` : `
            <div style="margin-top: 20px; padding-top: 16px; border-top: 1px solid #f1f5f9; display: flex; flex-direction: column; gap: 8px;">
              <button class="btn btn-primary" style="margin-top: 8px; background: var(--secondary); ${!state.isLockerOpen ? 'opacity: 0.5; cursor: not-allowed;' : ''}" onclick="${state.isLockerOpen ? `handlePurchase('${book.id}')` : ''}" ${!state.isLockerOpen ? 'disabled' : ''}>
                <i class="ph-shopping-cart"></i> この本を購入する
              </button>
              <button class="btn btn-secondary" style="border: 1px solid var(--primary); color: var(--primary); font-weight: 700; width: 100%; display: flex; align-items: center; justify-content: center; gap: 8px;" onclick="handleReserve('${book.id}')">
                <i class="ph-bookmark-simple"></i> この本を予約する
              </button>
            </div>
          `}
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
        <label class="form-label">バーコードスキャン</label>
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
          <button class="btn btn-secondary marking-btn" id="marking-none" onclick="setMarking('none')" style="background: #dcfce7; border-color: #166534;">なし</button>
          <button class="btn btn-secondary marking-btn" id="marking-few" onclick="setMarking('few')">ほとんどなし</button>
          <button class="btn btn-secondary marking-btn" id="marking-yes" onclick="setMarking('yes')">あり</button>
        </div>
      </div>
      <div class="form-group" style="margin-bottom: 24px;">
        <label class="form-label">傷、汚れ等</label>
        <div style="display: flex; gap: 10px;">
          <button class="btn btn-secondary damage-btn" id="damage-none" onclick="setDamage('none')" style="background: #dcfce7; border-color: #166534;">なし</button>
          <button class="btn btn-secondary damage-btn" id="damage-few" onclick="setDamage('few')">ほとんどなし</button>
          <button class="btn btn-secondary damage-btn" id="damage-yes" onclick="setDamage('yes')">あり</button>
        </div>
      </div>
      <div class="form-group" style="margin-bottom: 24px;">
        <label class="form-label">記述（特記事項など）</label>
        <textarea id="description-input" class="form-input" placeholder="例: 授業で指定された教科書です。数ページにマーカーがあります。" style="min-height: 80px; resize: vertical;"></textarea>
      </div>

      <p style="font-size: 0.65rem; color: var(--text-muted); text-align: center; margin-bottom: 12px;">※1000円以下は手数料50%、以上は一律500円</p>
      <button class="btn btn-primary" onclick="showSellConfirmation()" style="background: var(--secondary);"><i class="ph-check-circle"></i> 出品登録を完了し確認に進む</button>
    </div>

    <!-- カスタム確認モーダル -->
    <div id="sell-confirm-modal" class="login-overlay" style="display: none; align-items: center; justify-content: center; z-index: 2000; background: rgba(15, 23, 42, 0.4); backdrop-filter: blur(8px); -webkit-backdrop-filter: blur(8px); transition: all 0.3s ease;">
      <div class="card" style="width: 90%; max-width: 380px; padding: 32px 28px; margin: 0; text-align: center; border-radius: 24px; border: 1px solid rgba(255, 255, 255, 0.25); box-shadow: 0 20px 40px rgba(0, 0, 0, 0.2), inset 0 1px 0 rgba(255, 255, 255, 0.15); background: rgba(255, 255, 255, 0.95); animation: modalPopUp 0.3s cubic-bezier(0.34, 1.56, 0.64, 1) forwards;">
        <div class="logo-icon-large" style="width: 60px; height: 60px; font-size: 1.8rem; background: linear-gradient(135deg, #ef4444, #f87171); color: white; margin: 0 auto 20px; box-shadow: 0 8px 16px rgba(239, 68, 68, 0.2); display: flex; align-items: center; justify-content: center; border-radius: 50%;">⚠️</div>
        <h3 style="font-weight: 800; margin-bottom: 12px; font-size: 1.2rem; color: #1e293b;">重要：免責事項</h3>
        <p style="font-size: 0.8rem; line-height: 1.6; color: #7f1d1d; text-align: left; background: #fff5f5; padding: 18px; border-radius: 16px; margin-bottom: 24px; border: 1px solid #fee2e2; box-shadow: inset 0 2px 4px rgba(239, 68, 68, 0.05);">
          本サービスでの紛失・盗難・破損について、運営側は一切の責任を負いません。また、棚に本を置いた時点で上記に同意したものとみなします。
        </p>
        <div id="confirm-profit-summary" style="margin-bottom: 28px; font-weight: 800; font-size: 0.95rem; background: #f8fafc; padding: 14px; border-radius: 16px; border: 1px solid #e2e8f0;"></div>
        
        <div style="display: flex; flex-direction: column; gap: 12px;">
          <button class="btn btn-primary" onclick="handleFinalListBook()" style="background: linear-gradient(135deg, var(--secondary), #f59e0b); border: none; box-shadow: 0 4px 12px rgba(245, 158, 11, 0.25); font-weight: 800; padding: 16px 20px; border-radius: 14px; color: white;">同意してロッカーを開けて出品する</button>
          <button class="btn btn-secondary" onclick="hideSellConfirmation()" style="background: transparent; border: 1px solid #cbd5e1; color: #64748b; font-weight: 700; padding: 14px 20px; border-radius: 14px; transition: all 0.2s;">キャンセル</button>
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

  if (!idInput || !title || !priceInput) return showToast('必須項目（シール番号、タイトル、価格）を入力してください');
  if (price < 100) return showToast('価格は100円以上に設定してください');
  if (price < 0 || parseInt(idInput) < 0) return showToast('マイナスの値は入力できません');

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

window.handleFinalListBook = async () => {
  try {
    await verifyLocation();
  } catch (e) {
    return; // GPS制限によりキャンセル
  }

  const idInput = document.getElementById('id-input').value;
  const title = document.getElementById('title-input').value;
  const author = document.getElementById('author-input').value;
  const description = document.getElementById('description-input').value;
  const price = parseInt(document.getElementById('price-input').value);

  const bookId = idInput.padStart(3, '0');

  if (supabase) {
    try {
      const { error } = await supabase.from('books').insert({
        id: bookId,
        title,
        author,
        price,
        has_marking: currentMarking,
        damage: currentDamage,
        description,
        status: 'in-stock',
        seller: state.user.id
      });
      if (error) throw error;
      fetchBooks();
    } catch (err) {
      console.error(err);
      return showToast("本の登録エラー: " + err.message);
    }
  }

  hideSellConfirmation();

  // ハードウェア解錠リクエスト (出品)
  requestUnlock('sell', bookId);
};

const renderProfile = () => {
  if (!state.isLoggedIn) {
    renderLoginRequired("売上管理やアカウント情報の確認にはログインが必要です。");
    return;
  }
  state.currentView = 'profile';
  const mySold = state.books.filter(b => b.seller === state.user.id && b.status === 'sold');
  const totalProfit = mySold.reduce((sum, b) => sum + calculateProfit(b.price), 0);
  const myPurchases = state.books.filter(b => b.buyer === state.user.id && b.status === 'sold');
  const myReservations = state.books.filter(b => b.buyer === state.user.id && b.status === 'reserved');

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
        <h3 style="font-size: 0.9rem; margin-bottom: 12px; display: flex; justify-content: space-between;">予約中の本 <span style="font-size: 0.7rem; font-weight: 400;">(${myReservations.length}冊)</span></h3>
        ${myReservations.map(b => `
          <div style="background: rgba(79, 70, 229, 0.05); padding: 16px; border-radius: 12px; margin-bottom: 8px; border: 1px solid rgba(79, 70, 229, 0.2);">
            <div style="font-size: 0.8rem; font-weight: 800;">${b.title}</div>
            <div style="font-size: 0.7rem; color: var(--text-muted); margin-top: 4px;">価格: ¥${b.price} / シールNo.${b.id}</div>
            <div style="margin-top: 12px; display: flex; gap: 8px;">
              <button class="btn btn-primary" onclick="handleOpenLockerForReserve('${b.id}')" style="font-size: 0.75rem; padding: 8px 12px; width: auto; font-weight: 800; background: var(--primary); border: none;">
                <i class="ph-lock-open"></i> ロッカーを解錠して受け取る
              </button>
              <button class="btn btn-secondary" onclick="handleCancelReservation('${b.id}')" style="font-size: 0.75rem; padding: 8px 12px; width: auto; font-weight: 700; color: #991b1b; background: #fee2e2; border: none;">
                予約キャンセル
              </button>
            </div>
          </div>
        `).join('') || '<p style="font-size: 0.7rem; color: var(--text-muted); text-align: center;">予約中の本はありません</p>'}
      </div>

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
    
    <div style="padding: 0 20px; margin-bottom: 20px;">
      <a href="/about.html" class="btn btn-secondary" style="width: 100%; border: 1px solid var(--primary-light); color: var(--primary); text-decoration: none; font-weight: 800; font-size: 0.9rem; display: flex; align-items: center; gap: 8px; justify-content: center;">
        <i class="ph-info" style="font-size: 1.2rem;"></i> UniBook 運営団体・公式サイト
      </a>
    </div>

    <button class="btn btn-secondary" onclick="handleLogout()" style="margin: 0 20px 40px; width: calc(100% - 40px); background: #fee2e2; color: #991b1b; border: none;">ログアウト</button>
  `;
};

// --- 6. アクション ---
window.handleOpenLockerForView = async () => {
  if (!state.isLoggedIn) {
    return renderLoginRequired("ロッカーを開けるには、ログインが必要です。");
  }
  try {
    await verifyLocation();
  } catch (e) {
    return;
  }
  showTransactionUI('unlocking');
  requestUnlock('view', '000'); // 閲覧用の仮ID
};

window.handlePurchase = async (id) => {
  if (!state.isLoggedIn) {
    return renderLoginRequired("購入するには、ログインが必要です。");
  }

  // もし扉が開いていない場合は、先に解錠を促す
  if (!state.isLockerOpen) {
    showToast('先に「ロッカーを解錠して中身を確認する」ボタンを押して扉を開けてください', true);
    return;
  }

  // 購入処理 (DB更新と、ハードウェアへの完了リクエスト)
  requestCompletion('buy_confirm', id);
};

window.handleReserve = async (bookId) => {
  if (!state.isLoggedIn) {
    return renderLoginRequired("予約するには、ログインが必要です。");
  }

  const currentReservations = state.books.filter(b => b.buyer === state.user.id && b.status === 'reserved');
  if (currentReservations.length >= 3) {
    return showToast("一度に予約できるのは3冊までです", true);
  }

  try {
    if (supabase) {
      const { error } = await supabase
        .from('books')
        .update({ status: 'reserved', buyer: state.user.id, reserved_at: new Date().toISOString() })
        .eq('id', bookId);

      if (error) throw error;

      showToast("本の予約が完了しました！1日以内に取りに来てください。");
      await fetchBooks();
    }
  } catch (err) {
    console.error(err);
    showToast("予約エラー: " + err.message);
  }
};

window.handleOpenLockerForReserve = async (bookId) => {
  try {
    await verifyLocation();
  } catch (e) {
    return;
  }
  showTransactionUI('unlocking');
  requestUnlock('buy', bookId);
};

window.handleCancelReservation = async (bookId) => {
  if (!window.confirm("予約をキャンセルしますか？")) return;
  try {
    if (supabase) {
      const { error } = await supabase
        .from('books')
        .update({ status: 'in-stock', buyer: null })
        .eq('id', bookId);

      if (error) throw error;

      showToast("予約をキャンセルしました");
      await fetchBooks();
    }
  } catch (err) {
    console.error(err);
    showToast("予約キャンセルエラー: " + err.message);
  }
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

let currentMarking = 'none';
window.setMarking = (val) => {
  currentMarking = val;
  document.getElementById('marking-none').style.background = val === 'none' ? '#dcfce7' : 'white';
  document.getElementById('marking-none').style.borderColor = val === 'none' ? '#166534' : '#e2e8f0';
  document.getElementById('marking-few').style.background = val === 'few' ? '#fef9c3' : 'white';
  document.getElementById('marking-few').style.borderColor = val === 'few' ? '#854d0e' : '#e2e8f0';
  document.getElementById('marking-yes').style.background = val === 'yes' ? '#fee2e2' : 'white';
  document.getElementById('marking-yes').style.borderColor = val === 'yes' ? '#991b1b' : '#e2e8f0';
};

let currentDamage = 'none';
window.setDamage = (val) => {
  currentDamage = val;
  document.getElementById('damage-none').style.background = val === 'none' ? '#dcfce7' : 'white';
  document.getElementById('damage-none').style.borderColor = val === 'none' ? '#166534' : '#e2e8f0';
  document.getElementById('damage-few').style.background = val === 'few' ? '#fef9c3' : 'white';
  document.getElementById('damage-few').style.borderColor = val === 'few' ? '#854d0e' : '#e2e8f0';
  document.getElementById('damage-yes').style.background = val === 'yes' ? '#fee2e2' : 'white';
  document.getElementById('damage-yes').style.borderColor = val === 'yes' ? '#991b1b' : '#e2e8f0';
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

// --- 9. ハードウェア連携 (Supabase) ---
let hardwarePollingInterval = null;
let currentTransactionId = null;

window.requestUnlock = async (type, bookId) => {
  try {
    // 排他制御: 他のユーザーが操作中か確認
    const { data: hw, error: hwCheckErr } = await supabase.from('hardware_state').select('status').eq('id', 1).single();
    if (hwCheckErr) throw hwCheckErr;
    if (hw.status !== 'locked') {
      return showToast("現在他のユーザーがロッカーを操作中です。しばらくお待ちください。", true);
    }

    // 1. Transactionレコード作成
    const { data: tx, error: txErr } = await supabase
      .from('transactions')
      .insert([{ type: type, book_id: bookId }])
      .select()
      .single();

    if (txErr) throw txErr;
    currentTransactionId = tx.id;

    // 2. Hardware state更新 (unlock_requested)
    const { error: hwErr } = await supabase
      .from('hardware_state')
      .update({ status: 'unlock_requested', current_transaction_id: currentTransactionId })
      .eq('id', 1);

    if (hwErr) throw hwErr;

    // UI更新: 「解錠中...」
    showTransactionUI('unlocking');
    startPolling('unlocked', () => {
      state.isLockerOpen = true;
      showTransactionUI('unlocked', type, bookId);
    });

  } catch (err) {
    console.error(err);
    showToast("ハードウェア連携エラー: " + err.message);
  }
};

window.requestCompletion = async (action, bookId) => {
  if (action === 'buy_confirm') {
    // 購入確定の場合のみ、ここでDBをsoldにする
    try {
      const { error } = await supabase.from('books').update({ status: 'sold', buyer: state.user.id }).eq('id', bookId);
      if (error) throw error;
      fetchBooks();
    } catch(err) {
      console.error(err);
      return showToast("購入エラー: " + err.message);
    }
  }

  try {
    const { error: hwErr } = await supabase
      .from('hardware_state')
      .update({ status: 'completion_requested' })
      .eq('id', 1);

    if (hwErr) throw hwErr;

    // UI更新: 「施錠確認中...」
    showTransactionUI('locking', action, bookId);
    checkDoorLockWithTimeout(action, bookId);

  } catch (err) {
    console.error(err);
    showToast("完了リクエストエラー: " + err.message);
  }
};

window.retryUnlock = async (type, bookId) => {
  try {
    showTransactionUI('unlocking');
    const { error: hwErr } = await supabase
      .from('hardware_state')
      .update({ status: 'unlock_requested' })
      .eq('id', 1);
    if (hwErr) throw hwErr;

    startPolling('unlocked', () => {
      showTransactionUI('unlocked', type, bookId);
    });
  } catch(e) {
    console.error(e);
  }
};

const startPolling = (targetStatus, callback) => {
  if (hardwarePollingInterval) clearInterval(hardwarePollingInterval);

  hardwarePollingInterval = setInterval(async () => {
    try {
      const { data, error } = await supabase
        .from('hardware_state')
        .select('status')
        .eq('id', 1)
        .single();

      if (!error && data.status === targetStatus) {
        clearInterval(hardwarePollingInterval);
        callback();
      }
    } catch (e) {
      console.error("Polling error", e);
    }
  }, 2000); // 2秒ごとにポーリング
};

const checkDoorLockWithTimeout = (action, bookId) => {
  // 5秒待ってから1回だけチェックする
  setTimeout(async () => {
    try {
      const { data, error } = await supabase
        .from('hardware_state')
        .select('status')
        .eq('id', 1)
        .single();

      if (!error && data.status === 'locked') {
        state.isLockerOpen = false;
        showTransactionUI('completed', action);
        currentTransactionId = null;
      } else {
        showTransactionUI('not_locked', action, bookId);
      }
    } catch (e) {
      console.error(e);
      showTransactionUI('not_locked', action, bookId);
    }
  }, 5000);
};

window.retryLocking = async (action, bookId) => {
  try {
    showTransactionUI('locking', action, bookId);
    const { error: hwErr } = await supabase
      .from('hardware_state')
      .update({ status: 'completion_requested' })
      .eq('id', 1);
    if (hwErr) throw hwErr;
    checkDoorLockWithTimeout(action, bookId);
  } catch (e) {
    console.error(e);
    showToast("再確認エラー: " + e.message);
  }
};

const showTransactionUI = (step, type = 'buy', bookId = null) => {
  let overlay = document.getElementById('hardware-overlay');
  if (!overlay) {
    overlay = document.createElement('div');
    overlay.id = 'hardware-overlay';
    overlay.className = 'login-overlay animate-fade-in';
    overlay.style = 'display: flex; align-items: center; justify-content: center; z-index: 4000; background: rgba(0,0,0,0.8); position: fixed; inset: 0;';
    document.body.appendChild(overlay);
  }

  let html = '';
  if (step === 'unlocking') {
    html = `
      <div class="card" style="width: 90%; max-width: 360px; text-align: center;">
        <div class="spinner" style="margin: 0 auto 20px;"></div>
        <h3 style="font-weight: 800;">扉を解錠しています...</h3>
        <p style="font-size: 0.8rem; color: var(--text-muted); margin-top: 10px;">ハードウェア(ESP32)が応答するのをお待ちください。</p>
      </div>
    `;
  } else if (step === 'unlocked') {
    if (type === 'sell') {
      html = `
        <div class="card" style="width: 90%; max-width: 360px; text-align: center;">
          <div class="logo-icon-large" style="width: 56px; height: 56px; font-size: 1.5rem; background: var(--primary); margin-bottom: 20px;">🔓</div>
          <h3 style="font-weight: 800; color: var(--primary);">扉が開きました！</h3>
          <p style="font-size: 0.8rem; color: var(--text-dark); margin-top: 10px; background: #f8fafc; padding: 12px; border-radius: 8px;">
            本を入れて、扉をカチャッと閉めてください。
          </p>
          <div style="display: flex; flex-direction: column; gap: 12px; margin-top: 20px;">
            <button class="btn btn-primary" onclick="requestCompletion('sell', '${bookId}')" style="background: var(--secondary);">本を入れて、扉を閉めました</button>
            <button class="btn btn-secondary" onclick="retryUnlock('${type}', '${bookId}')" style="font-size: 0.75rem;">間違えて扉を閉めてしまった(開け直す)</button>
          </div>
        </div>
      `;
    } else if (type === 'view') {
      html = `
        <div class="card animate-fade-in" style="width: 90%; max-width: 360px; text-align: center;">
          <div class="logo-icon-large" style="width: 56px; height: 56px; font-size: 1.5rem; background: var(--primary); margin-bottom: 20px;">🔓</div>
          <h3 style="font-weight: 800; color: var(--primary);">扉が開きました！</h3>
          <p style="font-size: 0.8rem; color: var(--text-dark); margin-top: 10px; background: #f8fafc; padding: 12px; border-radius: 8px;">
            ロッカーの扉が開きました。<br>本を取り出して状態を確認してください。
          </p>
          <div style="display: flex; flex-direction: column; gap: 12px; margin-top: 20px;">
            <button class="btn btn-primary" onclick="closeViewUnlockUI()" style="background: var(--secondary);">確認しました</button>
          </div>
        </div>
      `;
    } else {
      html = `
        <div class="card" style="width: 90%; max-width: 360px; text-align: center;">
          <div class="logo-icon-large" style="width: 56px; height: 56px; font-size: 1.5rem; background: var(--primary); margin-bottom: 20px;">🔓</div>
          <h3 style="font-weight: 800; color: var(--primary);">扉が開きました！</h3>
          <p style="font-size: 0.8rem; color: var(--text-dark); margin-top: 10px; background: #f8fafc; padding: 12px; border-radius: 8px;">
            本を取り出して中身を確認してください。
          </p>
          <div style="display: flex; flex-direction: column; gap: 12px; margin-top: 20px;">
            <button class="btn btn-primary" onclick="requestCompletion('buy_confirm', '${bookId}')" style="background: var(--secondary);">購入を確定して、扉を閉めました</button>
            <button class="btn btn-secondary" onclick="requestCompletion('buy_cancel', '${bookId}')" style="background: #f1f5f9;">購入をやめて本を戻し、扉を閉めました</button>
            <button class="btn btn-secondary" onclick="retryUnlock('${type}', '${bookId}')" style="font-size: 0.75rem; border:none; color: var(--text-muted); background:transparent;">間違えて扉を閉めてしまった(開け直す)</button>
          </div>
        </div>
      `;
    }
  } else if (step === 'locking') {
    html = `
      <div class="card" style="width: 90%; max-width: 360px; text-align: center;">
        <div class="spinner" style="margin: 0 auto 20px;"></div>
        <h3 style="font-weight: 800;">扉の閉鎖を確認しています...</h3>
        <p style="font-size: 0.8rem; color: var(--text-muted); margin-top: 10px;">扉が確実に閉まっているかをハードウェアが確認し、完了処理を行います。</p>
      </div>
    `;
  } else if (step === 'not_locked') {
    html = `
      <div class="card" style="width: 90%; max-width: 360px; text-align: center; border: 2px solid var(--secondary);">
        <div class="logo-icon-large" style="width: 56px; height: 56px; font-size: 1.5rem; background: var(--secondary); margin-bottom: 20px;">⚠️</div>
        <h3 style="font-weight: 800; color: var(--secondary);">しまっていません</h3>
        <p style="font-size: 0.8rem; color: var(--text-dark); margin-top: 10px; background: #fff5f5; padding: 12px; border-radius: 8px;">
          扉が完全に閉まっていないか、センサーが検知できていません。扉をしっかり閉めてから、再確認ボタンを押してください。
        </p>
        <div style="display: flex; flex-direction: column; gap: 12px; margin-top: 20px;">
          <button class="btn btn-primary" onclick="retryLocking('${type}', '${bookId}')" style="background: var(--primary);">扉を閉めたので再確認する</button>
        </div>
      </div>
    `;
  } else if (step === 'completed') {
    const isCancel = type === 'buy_cancel';
    html = `
      <div class="card" style="width: 90%; max-width: 360px; text-align: center;">
        <div class="logo-icon-large" style="width: 56px; height: 56px; font-size: 1.5rem; background: var(--primary); margin-bottom: 20px;">🔒</div>
        <h3 style="font-weight: 800;">${isCancel ? 'キャンセル完了' : '取引完了！'}</h3>
        <p style="font-size: 0.8rem; color: var(--text-muted); margin-top: 10px;">ご利用ありがとうございました。</p>
        <button class="btn btn-primary" onclick="closeTransactionUI()" style="margin-top: 20px;">元の画面に戻る</button>
      </div>
    `;
  }
  overlay.innerHTML = html;
};

window.closeTransactionUI = () => {
  const overlay = document.getElementById('hardware-overlay');
  if (overlay) overlay.remove();
  state.isLockerOpen = false;
  setActiveNav('btn-home');
  renderHome();
};

window.closeViewUnlockUI = () => {
  const overlay = document.getElementById('hardware-overlay');
  if (overlay) overlay.remove();
  state.isLockerOpen = true;
  renderHome();
};

window.lockLockerSilently = async () => {
  try {
    showTransactionUI('locking');
    const { error: hwErr } = await supabase
      .from('hardware_state')
      .update({ status: 'completion_requested' })
      .eq('id', 1);

    if (hwErr) throw hwErr;

    checkDoorLockWithTimeout('buy_cancel', null);
  } catch (e) {
    console.error(e);
    showToast("施錠エラー: " + e.message);
  }
};

// --- 初期化 ---
window.addEventListener('DOMContentLoaded', () => {
  try {
    loadState();
    if (supabase) fetchBooks();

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
      <div class="logo-icon-large" style="width: 64px; height: 64px; font-size: 2rem;">U</div>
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
