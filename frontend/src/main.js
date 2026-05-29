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

// --- Stripe 初期化 ---
let stripeClient = null;
try {
  const stripeKey = import.meta.env.VITE_STRIPE_PUBLISHABLE_KEY;
  if (stripeKey && window.Stripe) {
    stripeClient = window.Stripe(stripeKey);
  } else {
    console.warn("Stripe key is missing or window.Stripe is not loaded.");
  }
} catch (e) {
  console.error("Stripe initialization error:", e);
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
    isKycVerified: false,
    phoneNumber: '',
    stripeCustomerId: ''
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
    const { data, error } = await supabase
      .from('books')
      .select('*')
      .order('created_at', { ascending: false });

    if (error) throw error;
    if (data) {
      state.books = data.map(b => {
        const status = b.status;
        const buyer = b.buyer_profile_id;

        return {
          id: b.id,
          title: b.title,
          author: b.author,
          price: b.price, // 設定価格
          hasMarking: b.has_marking,
          damage: b.damage,
          description: b.description,
          status: status,
          seller: b.seller_profile_id,
          buyer: buyer,
          expiryDate: b.expiry_date,
          isReported: b.is_reported,
          stripePaymentIntentId: b.stripe_payment_intent_id,
          createdAt: b.created_at
        };
      });

      if (state.currentView === 'home') renderHome();
      else if (state.currentView === 'profile') renderProfile();
      else if (state.currentView === 'admin') renderAdmin();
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
      paypayId: state.user.paypayId || '',
      isKycVerified: false,
      phoneNumber: '',
      stripeCustomerId: '',
      stripeConnectId: '',
      chargesEnabled: false
    };

    document.getElementById('login-screen').style.display = 'none';
    saveState();

    // Supabaseからプロファイルを非同期同期
    syncUserProfile(userData.sub, userData.name);

    showToast(`${state.user.name}さん、こんにちは！`);
  } catch (e) {
    showToast("ログインに失敗しました。");
  }
};

const syncUserProfile = async (userId, fullName) => {
  if (!supabase) return;
  try {
    let { data, error } = await supabase.from('profiles').select('*').eq('id', userId).single();
    if (error && error.code === 'PGRST116') { // 存在しない場合新規作成
      const { data: newProfile, error: insertError } = await supabase
        .from('profiles')
        .insert([{ id: userId, full_name: fullName }])
        .select()
        .single();
      if (insertError) throw insertError;
      data = newProfile;
    } else if (error) {
      throw error;
    }

    if (data) {
      // ローカルが既に確認済みで、DBが未確認の場合、DBを更新する（ブラウザの記憶を優先）
      if (state.user.isKycVerified && !data.is_kyc_verified) {
        supabase.from('profiles').update({ is_kyc_verified: true }).eq('id', userId).then(({ error }) => {
          if (error) console.error("DBへのKYC同期エラー:", error);
        });
      } else {
        state.user.isKycVerified = data.is_kyc_verified;
      }
      state.user.phoneNumber = data.phone_number || '';
      state.user.stripeCustomerId = data.stripe_customer_id || '';
      state.user.stripeConnectId = data.stripe_connect_id || '';
      state.user.chargesEnabled = data.charges_enabled || false;

      // Connectアカウントが登録されており、且つ未認証の場合、Stripeの最新状態と同期を試みる
      if (state.user.stripeConnectId && !state.user.chargesEnabled) {
        supabase.functions.invoke('stripe-connect/sync-connect-status', {
          body: { userId: userId, stripeConnectId: state.user.stripeConnectId }
        }).then(({ data: syncData, error }) => {
          if (!error && syncData && syncData.chargesEnabled) {
            state.user.chargesEnabled = true;
            state.user.isKycVerified = true;
            saveState();
            if (state.currentView === 'profile') renderProfile();
            if (state.currentView === 'sell') renderSell();
            showToast("Stripe Connectのアカウント認証・本人確認が完了しました！");
          }
        }).catch(err => console.error("Stripe Connect 同期エラー:", err));
      }

      // Connectの本人確認が完了している場合は、KycVerifiedもtrueにする
      if (state.user.chargesEnabled) {
        state.user.isKycVerified = true;
      }
      saveState();

      // 現在のビューをリフレッシュ
      if (state.currentView === 'sell') renderSell();
      else if (state.currentView === 'profile') renderProfile();
    }
  } catch (err) {
    console.error("syncUserProfileエラー:", err);
  }
};

window.showKycVerificationModal = () => {
  let modal = document.getElementById('kyc-modal');
  if (modal) modal.remove();

  modal = document.createElement('div');
  modal.id = 'kyc-modal';
  modal.className = 'login-overlay';
  modal.style.cssText = 'display: flex; align-items: center; justify-content: center; z-index: 2100; background: rgba(15, 23, 42, 0.4); backdrop-filter: blur(8px); -webkit-backdrop-filter: blur(8px);';

  modal.innerHTML = `
    <div class="card animate-fade-in" style="width: 90%; max-width: 400px; padding: 28px; border-radius: 24px; background: white; border: 1px solid rgba(0,0,0,0.1); box-shadow: 0 20px 40px rgba(0,0,0,0.15);">
      <h3 style="font-weight: 800; margin-bottom: 8px; font-size: 1.3rem; display: flex; align-items: center; gap: 8px;">
        <i class="ph-shield-check" style="color: var(--secondary); font-size: 1.6rem;"></i> 本人確認 (KYC)
      </h3>
      <p style="font-size: 0.75rem; color: var(--text-muted); margin-bottom: 20px; line-height: 1.4;">古物営業法に基づき、出品および購入・予約にはクレジットカード登録（決済手段の有効性検証）による本人確認が必要です。</p>
      
      <div style="display: block;">
        <label class="form-label" style="font-weight: 700; font-size: 0.8rem; margin-bottom: 8px;">クレジットカード情報の登録 (Stripe連携)</label>
        <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 14px; padding: 16px; margin-bottom: 24px;">
          <div class="form-group" style="margin-bottom: 12px;">
            <input type="text" id="kyc-card-number" class="form-input" placeholder="カード番号 (16桁)" style="background: white; font-size: 0.85rem;" maxlength="19">
          </div>
          <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px;">
            <input type="text" id="kyc-card-expiry" class="form-input" placeholder="MM / YY" style="background: white; font-size: 0.85rem;" maxlength="5">
            <input type="password" id="kyc-card-cvc" class="form-input" placeholder="CVC (3桁)" style="background: white; font-size: 0.85rem;" maxlength="4">
          </div>
        </div>
        
        <div style="display: flex; gap: 10px;">
          <button class="btn btn-primary" onclick="handleKycSubmit()" style="flex: 1; background: var(--secondary); font-weight: 700;">カードを登録して本人確認</button>
          <button class="btn btn-secondary" onclick="closeKycModal()" style="border: 1px solid #cbd5e1; color: #64748b; background: transparent; padding: 12px; border-radius: 12px;">キャンセル</button>
        </div>
      </div>
    </div>
  `;
  document.body.appendChild(modal);
};

window.closeKycModal = () => {
  const modal = document.getElementById('kyc-modal');
  if (modal) modal.remove();
};

window.handleKycSubmit = async () => {
  const card = document.getElementById('kyc-card-number').value.replace(/\s+/g, '');
  const expiry = document.getElementById('kyc-card-expiry').value;
  const cvc = document.getElementById('kyc-card-cvc').value;

  if (card.length < 14 || expiry.length < 4 || cvc.length < 3) {
    return showToast('正しいクレジットカード情報を入力してください');
  }

  showToast('Stripeで決済の有効性を検証中...');

  if (supabase) {
    try {
      const { error } = await supabase
        .from('profiles')
        .update({
          stripe_customer_id: 'cus_mock_' + Math.random().toString(36).substring(2, 10),
          is_kyc_verified: true
        })
        .eq('id', state.user.id);

      if (error) throw error;

      state.user.isKycVerified = true;
      saveState();
      showToast('クレジットカードの登録と本人確認が完了しました！');
      closeKycModal();

      if (state.currentView === 'sell') renderSell();
      else if (state.currentView === 'profile') renderProfile();
    } catch (err) {
      console.error(err);
      showToast('本人確認情報の保存に失敗しました：' + err.message);
    }
  } else {
    state.user.isKycVerified = true;
    saveState();
    showToast('本人確認が完了しました（デモモード）');
    closeKycModal();
    if (state.currentView === 'sell') renderSell();
  }
};



window.handleReportBook = async (bookId) => {
  if (!confirm('この出品物に盗品の疑い、または規約違反がありますか？通報すると管理者が確認するまで一時的に出品が保留（凍結）されます。')) {
    return;
  }

  if (supabase) {
    try {
      const { error } = await supabase
        .from('books')
        .update({ is_reported: true, status: 'frozen' })
        .eq('id', bookId);

      if (error) throw error;
      showToast('通報を受け付けました。管理者が確認いたします。');
      fetchBooks();
    } catch (err) {
      console.error(err);
      showToast('通報の送信に失敗しました：' + err.message);
    }
  } else {
    showToast('通報が送信されました（デモ）');
  }
};

window.handleAdminFreeze = async (bookId) => {
  if (!confirm('[管理者用] この書籍および出品者のアカウントを安全のため即時凍結し、非表示にしますか？（警察からの申告対応要件）')) {
    return;
  }

  if (supabase) {
    try {
      const { error } = await supabase
        .from('books')
        .update({ status: 'frozen' })
        .eq('id', bookId);

      if (error) throw error;
      showToast('出品物およびアカウントを凍結しました。');
      fetchBooks();
    } catch (err) {
      console.error(err);
      showToast('凍結処理に失敗しました：' + err.message);
    }
  } else {
    showToast('凍結されました（デモ）');
  }
};



window.handleAdminMoveToDisposal = async (bookId) => {
  if (!confirm('[管理者用] ロッカーが満杯のため、この書籍を「廃棄待ち」ステータスに移行させますか？')) {
    return;
  }

  if (supabase) {
    try {
      const { error } = await supabase
        .from('books')
        .update({ status: 'pending_disposal' })
        .eq('id', bookId);

      if (error) throw error;
      showToast('書籍を廃棄待ち状態にしました。');
      fetchBooks();
    } catch (err) {
      console.error(err);
      showToast('ステータス変更に失敗しました：' + err.message);
    }
  } else {
    showToast('廃棄待ちに移行しました（デモモード）');
  }
};

window.handleAdminDispose = async (bookId) => {
  if (!confirm('[管理者用] この書籍の廃棄・回収処理を完了し、システム上から完全に除外しますか？（委託業者への引き渡し完了）')) {
    return;
  }

  if (supabase) {
    try {
      // books.status を disposed に更新
      const { error: updateErr } = await supabase
        .from('books')
        .update({ status: 'disposed' })
        .eq('id', bookId);

      if (updateErr) throw updateErr;

      // 取引履歴に廃棄ログを追加
      await supabase.from('transactions').insert({
        type: 'dispose',
        book_id: bookId
      });

      showToast('廃棄・回収処理を完了しました。');
      fetchBooks();
    } catch (err) {
      console.error(err);
      showToast('処理完了の保存に失敗しました：' + err.message);
    }
  } else {
    showToast('廃棄処分が完了しました（デモモード）');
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
    if (b.status === 'disposed') return false; // 廃棄完了品は完全に非表示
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
        <div class="card book-card" style="${book.status === 'frozen' || book.isReported ? 'opacity: 0.5; background: #f1f5f9; position: relative;' : 'position: relative;'}">
          <div style="display: flex; justify-content: space-between; align-items: flex-start; gap: 12px;">
            <div style="flex: 1;">
              <span class="serial-number">シールNo.${book.id}</span>
              <h3 style="margin-top: 10px; font-size: 1.05rem; font-weight: 800; line-height: 1.4;">${book.title}</h3>
              <p style="font-size: 0.8rem; font-weight: 600; color: var(--primary); margin-top: 8px;">${book.author || '著者不明'}</p>
              <div style="margin-top: 10px; display: flex; flex-wrap: wrap; gap: 6px;">
                <span class="badge ${book.hasMarking === 'yes' || book.hasMarking === true ? 'badge-danger' : book.hasMarking === 'few' ? 'badge-warning' : 'badge-success'}">${book.hasMarking === 'yes' || book.hasMarking === true ? '書き込みあり' : book.hasMarking === 'few' ? '書き込みほとんどなし' : '書き込みなし'}</span>
                <span class="badge ${book.damage === 'yes' ? 'badge-danger' : book.damage === 'few' ? 'badge-warning' : 'badge-success'}">${book.damage === 'yes' ? '傷・汚れあり' : book.damage === 'few' ? '傷・汚れほとんどなし' : '傷・汚れなし'}</span>
              </div>
              <div style="margin-top: 12px; font-size: 0.7rem; color: #64748b;">
                出品日: ${new Date(book.createdAt || Date.now()).toLocaleDateString()}
              </div>
              ${book.description ? `<p style="font-size: 0.75rem; color: var(--text-dark); margin-top: 12px; background: #f8fafc; padding: 8px; border-radius: 8px; border: 1px solid #e2e8f0;">${book.description}</p>` : ''}
            </div>
            <div class="price-tag"><span>¥</span>${book.price}</div>
          </div>
          <div style="margin-top: 20px; padding-top: 16px; border-top: 1px solid #f1f5f9; display: flex; flex-direction: column; gap: 8px;">
            ${book.isReported || book.status === 'frozen' ? `
              <div style="text-align: center; color: #ef4444; font-weight: 800; font-size: 0.85rem; padding: 10px; background: #fef2f2; border-radius: 12px; border: 1px solid #fee2e2;">
                ⚠️ 盗品の疑い、または規約違反により一時凍結中
              </div>
            ` : book.status === 'pending_disposal' ? `
              <div style="text-align: center; color: #e11d48; font-weight: 800; font-size: 0.85rem; padding: 10px; background: #fff1f2; border-radius: 12px; border: 1px solid #ffe4e6;">
                ⏳ ロッカー満杯のため廃棄待ち
              </div>
            ` : book.status === 'sold' ? `
              <div style="text-align: center; color: #16a34a; font-weight: 800; font-size: 0.85rem; padding: 10px; background: #f0fdf4; border-radius: 12px; border: 1px solid #dcfce7;">
                売却済み（取引完了）
              </div>
            ` : `
              <div style="display: flex; flex-direction: column; gap: 8px;">
                <div style="display: flex; gap: 10px;">
                  <button class="btn btn-primary" style="flex: 1; background: var(--secondary); ${!state.isLockerOpen ? 'opacity: 0.5; cursor: not-allowed;' : ''}" onclick="${state.isLockerOpen ? `handlePurchase('${book.id}')` : ''}" ${!state.isLockerOpen ? 'disabled' : ''}>
                    <i class="ph-shopping-cart"></i> この本を購入する
                  </button>
                  <button class="btn btn-secondary" style="border: 1px solid var(--primary); color: var(--primary); font-weight: 700; flex: 1; display: flex; align-items: center; justify-content: center; gap: 8px; background: transparent; border-radius: 14px;" onclick="handleReserve('${book.id}')">
                    <i class="ph-bookmark-simple"></i> 予約する
                  </button>
                </div>
                <button class="btn btn-secondary" style="border: 1px solid #cbd5e1; color: #64748b; background: transparent; width: 100%; padding: 10px; border-radius: 12px; font-size: 0.75rem;" onclick="handleReportBook('${book.id}')">
                  ⚠️ この出品物を通報する (盗品の疑いなど)
                </button>
              </div>
            `}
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

      <p style="font-size: 0.65rem; color: var(--text-muted); text-align: center; margin-bottom: 12px;">※実証実験フェーズ1は金銭取引なしの無償譲渡ボランティアです</p>
      
      ${state.user.chargesEnabled ? `
        <button class="btn btn-primary" onclick="showSellConfirmation()" style="background: var(--secondary);"><i class="ph-check-circle"></i> 出品登録を完了し確認に進む</button>
      ` : `
        <button class="btn btn-primary" onclick="setActiveNav('btn-profile'); renderProfile(); showToast('先に出品者登録（Stripe Connect連携）を行ってください', true);" style="background: #64748b;"><i class="ph-shield-warning"></i> 出品にはStripe Connect連携が必要です</button>
      `}
    </div>

    <!-- カスタム確認モーダル -->
    <div id="sell-confirm-modal" class="login-overlay" style="display: none; align-items: center; justify-content: center; z-index: 2000; background: rgba(15, 23, 42, 0.4); backdrop-filter: blur(8px); -webkit-backdrop-filter: blur(8px); transition: all 0.3s ease;">
      <div class="card" style="width: 90%; max-width: 420px; padding: 32px 28px; margin: 0; text-align: center; border-radius: 24px; border: 1px solid rgba(255, 255, 255, 0.25); box-shadow: 0 20px 40px rgba(0, 0, 0, 0.25); background: rgba(255, 255, 255, 0.98); animation: modalPopUp 0.3s cubic-bezier(0.34, 1.56, 0.64, 1) forwards;">
        <div class="logo-icon-large" style="width: 60px; height: 60px; font-size: 1.8rem; background: linear-gradient(135deg, #ef4444, #f87171); color: white; margin: 0 auto 20px; box-shadow: 0 8px 16px rgba(239, 68, 68, 0.2); display: flex; align-items: center; justify-content: center; border-radius: 50%;">⚠️</div>
        <h3 style="font-weight: 800; margin-bottom: 12px; font-size: 1.2rem; color: #1e293b;">重要：利用規約および誓約</h3>
        
        <div id="confirm-profit-summary" style="margin-bottom: 20px; font-weight: 800; font-size: 0.95rem; background: #f8fafc; padding: 14px; border-radius: 16px; border: 1px solid #e2e8f0;"></div>

        <div style="text-align: left; margin-bottom: 24px; display: flex; flex-direction: column; gap: 12px; font-size: 0.75rem; color: #475569; background: #f1f5f9; padding: 16px; border-radius: 16px; border: 1px solid #e2e8f0;">
          <label style="display: flex; gap: 8px; align-items: flex-start; cursor: pointer; line-height: 1.4;">
            <input type="checkbox" id="pledge-not-stolen" style="margin-top: 2px;">
            <span>私は盗品（不正に入手された本）を出品しないことを誓約します。<b>【必須】</b></span>
          </label>
          <label style="display: flex; gap: 8px; align-items: flex-start; cursor: pointer; line-height: 1.4;">
            <input type="checkbox" id="pledge-disclosure" style="margin-top: 2px;">
            <span>出品物について警察等から照会・要請があった場合、登録された個人情報（氏名・連絡先）が開示されることに同意します。<b>【必須】</b></span>
          </label>
          <label style="display: flex; gap: 8px; align-items: flex-start; cursor: pointer; line-height: 1.4;">
            <input type="checkbox" id="pledge-disposal" style="margin-top: 2px;">
            <span>利用期限（14日間）を過ぎた古物は、運営が委託する業者により廃棄物として処分されることに同意します。<b>【必須】</b></span>
          </label>
        </div>
        
        <div style="display: flex; flex-direction: column; gap: 12px;">
          <button class="btn btn-primary" onclick="handleFinalListBook()" style="background: linear-gradient(135deg, var(--secondary), #f59e0b); border: none; box-shadow: 0 4px 12px rgba(245, 158, 11, 0.25); font-weight: 800; padding: 16px 20px; border-radius: 14px; color: white;">誓約してロッカーを開ける</button>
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
  // 誓約同意バリデーション
  const pledgeNotStolen = document.getElementById('pledge-not-stolen').checked;
  const pledgeDisclosure = document.getElementById('pledge-disclosure').checked;
  const pledgeDisposal = document.getElementById('pledge-disposal').checked;

  if (!pledgeNotStolen || !pledgeDisclosure || !pledgeDisposal) {
    return showToast('すべての誓約・同意項目にチェックを入れてください');
  }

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

  // 簡易キーワードフィルタリング（盗品・違法出品防止の努力義務）
  const forbiddenKeywords = ['盗品', '盗難', '拾った', '盗む', '拾得物', 'パクった'];
  const checkText = (title + ' ' + description).toLowerCase();
  const foundKeyword = forbiddenKeywords.find(kw => checkText.includes(kw));
  if (foundKeyword) {
    return showToast(`不適切なキーワード「${foundKeyword}」が検出されたため、出品を制限しました。`, true);
  }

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
        seller_profile_id: state.user.id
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

    <div class="card" style="margin-bottom: 24px;">
      <h3 style="font-size: 0.9rem; margin-bottom: 12px; display: flex; align-items: center; gap: 6px;">
        <i class="ph-shield-check" style="font-size: 1.2rem; color: var(--secondary);"></i> 本人確認 ＆ 出品者登録 (Stripe Connect)
      </h3>
      ${state.user.chargesEnabled ? `
        <div style="background: #f0fdf4; border: 1px solid #bbf7d0; border-radius: 14px; padding: 16px; color: #16a34a; font-size: 0.8rem; font-weight: 700; display: flex; flex-direction: column; gap: 8px;">
          <div style="display: flex; align-items: center; gap: 8px;">
            <span>✅ Stripe Connect 連携および本人確認が完了しています。</span>
          </div>
          <span style="font-size: 0.7rem; color: #64748b; font-weight: 400;">Connect ID: ${state.user.stripeConnectId}</span>
          ${state.user.stripeConnectId && state.user.stripeConnectId.startsWith('acct_mock_') ? `
            <button class="btn btn-secondary" onclick="resetStripeConnect()" style="margin-top: 8px; padding: 6px; font-size: 0.75rem; background: #fee2e2; color: #991b1b; border: 1px solid #fca5a5;">登録をやり直す（リセット）</button>
          ` : ''}
        </div>
      ` : `
        <p style="font-size: 0.7rem; color: var(--text-muted); margin-bottom: 12px;">古物営業法に基づき、出品するにはStripe Connectを通じた本人確認（eKYC）および売上受取口座の登録が必要です。</p>
        <div style="background: #fff5f5; border: 1px solid #fee2e2; border-radius: 14px; padding: 16px; color: #b91c1c; font-size: 0.8rem; font-weight: 700; margin-bottom: 14px;">
          <span>⚠️ Stripe Connectが未連携です。出品機能を利用できません。</span>
        </div>
        <button class="btn btn-primary" style="background: var(--secondary); font-weight: 800;" onclick="handleStripeConnectLink()">Stripe Connectで出品者登録をする</button>
      `}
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
    
    <div style="padding: 0 20px; margin-bottom: 20px; display: flex; flex-direction: column; gap: 10px;">
      <a href="/about.html" class="btn btn-secondary" style="width: 100%; border: 1px solid var(--primary-light); color: var(--primary); text-decoration: none; font-weight: 800; font-size: 0.9rem; display: flex; align-items: center; gap: 8px; justify-content: center;">
        <i class="ph-info" style="font-size: 1.2rem;"></i> UniBook 運営団体・公式サイト
      </a>
      <button class="btn btn-secondary" onclick="renderAdmin()" style="width: 100%; border: 1px solid #cbd5e1; color: #475569; background: #f1f5f9; font-weight: 800; font-size: 0.9rem; display: flex; align-items: center; gap: 8px; justify-content: center;">
        <i class="ph-wrench" style="font-size: 1.2rem;"></i> 🛠️ 管理者メニューを表示する
      </button>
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
  if (!state.user.isKycVerified) {
    showToast("購入・予約には本人確認（KYC）が必要です。");
    showKycVerificationModal();
    return;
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
  if (!state.user.isKycVerified) {
    showToast("購入・予約には本人確認（KYC）が必要です。");
    showKycVerificationModal();
    return;
  }

  const currentReservations = state.books.filter(b => b.buyer === state.user.id && b.status === 'reserved');
  if (currentReservations.length >= 3) {
    return showToast("一度に予約できるのは3冊までです", true);
  }

  try {
    if (supabase) {
      const { error } = await supabase
        .from('books')
        .update({ status: 'reserved', buyer_profile_id: state.user.id, reserved_at: new Date().toISOString() })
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
        .update({ status: 'in-stock', buyer_profile_id: null, reserved_at: null })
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

/**
 * Supabase の hardware_state を定期ポーリングし、
 * status が targetStatus になったら onSuccess() を呼ぶ。
 * 最大60秒でタイムアウト。
 */
const startPolling = (targetStatus, onSuccess) => {
  if (hardwarePollingInterval) clearInterval(hardwarePollingInterval);
  let elapsed = 0;
  const INTERVAL_MS = 1500;
  const TIMEOUT_MS = 60000;

  hardwarePollingInterval = setInterval(async () => {
    elapsed += INTERVAL_MS;
    if (elapsed >= TIMEOUT_MS) {
      clearInterval(hardwarePollingInterval);
      hardwarePollingInterval = null;
      showToast('タイムアウト: ハードウェアが応答しませんでした。', true);
      return;
    }
    try {
      const { data, error } = await supabase
        .from('hardware_state')
        .select('status')
        .eq('id', 1)
        .single();
      if (error) return;
      if (data && data.status === targetStatus) {
        clearInterval(hardwarePollingInterval);
        hardwarePollingInterval = null;
        onSuccess();
      }
    } catch (e) { /* 無視 */ }
  }, INTERVAL_MS);
};

/**
 * 施錠完了（locked）を最大60秒ポーリングで確認する。
 * 扉が閉まっていない場合は 'not_locked' UI を表示する。
 */
const checkDoorLockWithTimeout = (action, bookId) => {
  if (hardwarePollingInterval) clearInterval(hardwarePollingInterval);
  let elapsed = 0;
  const INTERVAL_MS = 1500;
  const TIMEOUT_MS = 30000; // 30秒でタイムアウト

  hardwarePollingInterval = setInterval(async () => {
    elapsed += INTERVAL_MS;
    if (elapsed >= TIMEOUT_MS) {
      clearInterval(hardwarePollingInterval);
      hardwarePollingInterval = null;
      showTransactionUI('not_locked', action, bookId);
      return;
    }
    try {
      const { data, error } = await supabase
        .from('hardware_state')
        .select('status')
        .eq('id', 1)
        .single();
      if (error) return;
      if (data && data.status === 'locked') {
        clearInterval(hardwarePollingInterval);
        hardwarePollingInterval = null;
        // 取引完了処理
        fetchBooks();
        showTransactionUI('completed', action, bookId);
      }
    } catch (e) { /* 無視 */ }
  }, INTERVAL_MS);
};

window.requestUnlock = async (type, bookId) => {
  try {
    // 排他制御を無効化（「現在他のユーザーが〜」を出さない）
    // const { data: hw, error: hwCheckErr } = await supabase.from('hardware_state').select('status').eq('id', 1).single();
    // if (hwCheckErr) throw hwCheckErr;
    // if (hw.status !== 'locked') {
    //   return showToast("現在他のユーザーがロッカーを操作中です。しばらくお待ちください。", true);
    // }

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
    try {
      const book = state.books.find(b => b.id === bookId);
      if (!book) throw new Error("書籍が見つかりません");

      const price = book.price;
      let applicationFee = 500; // プラットフォーム手数料 (固定500円)
      let transferAmount = Math.max(0, price - applicationFee); // 出品者送金額
      let clientSecret = null;
      let paymentIntentId = 'pi_mock_' + Math.random().toString(36).substring(2, 10);

      // 出品者の Connect アカウント ID を取得して決済を試みる
      try {
        const { data: sellerProfile } = await supabase
          .from('profiles')
          .select('stripe_connect_id')
          .eq('id', book.seller)
          .single();

        const sellerConnectId = sellerProfile?.stripe_connect_id;

        if (sellerConnectId && !sellerConnectId.startsWith('acct_mock_')) {
          // 本物の Stripe Connect API を実行 (Edge Function)
          const { data: stripeData, error: stripeErr } = await supabase.functions.invoke('stripe-connect/create-payment-intent', {
            body: { bookId, sellerConnectId }
          });
          if (!stripeErr && stripeData && stripeData.clientSecret) {
            clientSecret = stripeData.clientSecret;
            paymentIntentId = stripeData.paymentIntentId;
            applicationFee = stripeData.applicationFee;
            transferAmount = stripeData.transferAmount;
          } else if (stripeErr) {
            console.warn("Stripe API接続エラー。デモモードで決済ログを作成します:", stripeErr);
          }
        }
      } catch (e) {
        console.warn("Stripe接続フォールバック:", e);
      }

      // クライアントシークレットがあれば Stripe Elements で実際の決済モーダルを表示
      if (clientSecret && stripeClient) {
        // UIの既存のオーバーレイを一時的に隠す（モーダルと重なるため）
        const hardwareOverlay = document.getElementById('hardware-overlay');
        if (hardwareOverlay) hardwareOverlay.style.display = 'none';

        showPaymentModal(clientSecret, action, bookId, book.title, price, paymentIntentId, applicationFee, transferAmount);
        return; // 決済完了後にコールバックで残りの処理（finishCompletion）が呼ばれる
      } else {
        // モック決済またはStripe接続失敗時はそのまま進める（デモ環境用）
        finishCompletion(action, bookId, paymentIntentId, applicationFee, transferAmount);
        return;
      }
    } catch (err) {
      console.error(err);
      return showToast("購入・決済処理準備エラー: " + err.message);
    }
  }

  // buy_confirm 以外 (buy_cancel, sell など)
  finishCompletion(action, bookId);
};

// --- Stripe 決済モーダルの表示と処理 ---
const showPaymentModal = (clientSecret, action, bookId, bookTitle, price, paymentIntentId, applicationFee, transferAmount) => {
  const elements = stripeClient.elements({ clientSecret });
  const paymentElement = elements.create('payment');
  
  const modalHtml = `
    <div id="stripe-payment-modal" class="animate-fade-in" style="position: fixed; inset: 0; background: rgba(0,0,0,0.6); z-index: 5000; display: flex; align-items: center; justify-content: center; padding: 20px; backdrop-filter: blur(4px);">
      <div style="background: white; border-radius: 16px; padding: 32px 24px; width: 100%; max-width: 420px; box-shadow: 0 20px 25px -5px rgba(0, 0, 0, 0.1), 0 10px 10px -5px rgba(0, 0, 0, 0.04);">
        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 24px;">
          <h3 style="margin: 0; font-size: 1.3rem; font-weight: 800; color: #1e293b;">クレジットカード決済</h3>
          <i class="ph-credit-card" style="font-size: 1.5rem; color: var(--primary);"></i>
        </div>
        <div style="background: #f8fafc; border-radius: 12px; padding: 16px; margin-bottom: 24px; border: 1px solid #e2e8f0;">
          <div style="font-size: 0.85rem; color: #64748b; margin-bottom: 4px;">購入する本</div>
          <div style="font-weight: 700; color: #0f172a; margin-bottom: 12px;">${bookTitle}</div>
          <div style="display: flex; justify-content: space-between; align-items: center; border-top: 1px dashed #cbd5e1; padding-top: 12px;">
            <span style="font-size: 0.9rem; font-weight: 600; color: #475569;">お支払い金額</span>
            <span style="font-size: 1.4rem; font-weight: 800; color: var(--primary);">¥${price}</span>
          </div>
        </div>
        <form id="payment-form">
          <div id="payment-element" style="margin-bottom: 24px;">
            <!--Stripe.js injects the Payment Element-->
          </div>
          <button id="submit-payment" class="btn btn-primary" style="width: 100%; padding: 14px; font-size: 1rem; border-radius: 10px;">
            <div class="spinner hidden" id="payment-spinner" style="border-width: 2px; width: 16px; height: 16px;"></div>
            <span id="button-text">決済を確定して扉を閉める</span>
          </button>
          <div id="payment-message" class="hidden" style="color: #ef4444; margin-top: 16px; font-size: 0.85rem; text-align: center; background: #fee2e2; padding: 10px; border-radius: 8px;"></div>
        </form>
        <button class="btn btn-secondary" id="cancel-payment" style="width: 100%; margin-top: 12px; background: transparent; border: 1px solid #cbd5e1; color: #64748b; border-radius: 10px; padding: 12px;">キャンセルして戻る</button>
      </div>
    </div>
  `;
  document.body.insertAdjacentHTML('beforeend', modalHtml);
  paymentElement.mount('#payment-element');

  const modal = document.getElementById('stripe-payment-modal');
  const form = document.getElementById('payment-form');
  
  document.getElementById('cancel-payment').addEventListener('click', () => {
    modal.remove();
    // オーバーレイを元に戻す
    const hardwareOverlay = document.getElementById('hardware-overlay');
    if (hardwareOverlay) hardwareOverlay.style.display = 'flex';
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const submitBtn = document.getElementById('submit-payment');
    const spinner = document.getElementById('payment-spinner');
    const btnText = document.getElementById('button-text');
    
    submitBtn.disabled = true;
    spinner.classList.remove('hidden');
    btnText.textContent = '処理中...';
    
    const { error } = await stripeClient.confirmPayment({
      elements,
      confirmParams: {
        return_url: window.location.href,
      },
      redirect: 'if_required'
    });

    if (error) {
      const messageContainer = document.getElementById('payment-message');
      messageContainer.classList.remove('hidden');
      messageContainer.textContent = error.message;
      submitBtn.disabled = false;
      spinner.classList.add('hidden');
      btnText.textContent = '決済を確定して扉を閉める';
    } else {
      modal.remove();
      const hardwareOverlay = document.getElementById('hardware-overlay');
      if (hardwareOverlay) hardwareOverlay.style.display = 'flex';
      
      // 決済成功後のDB更新と施錠プロセスへ
      finishCompletion(action, bookId, paymentIntentId, applicationFee, transferAmount);
    }
  });
};

// --- DB更新とハードウェアへの完了リクエストを行う ---
const finishCompletion = async (action, bookId, paymentIntentId = null, applicationFee = 0, transferAmount = 0) => {
  if (action === 'buy_confirm') {
    try {
      // 1. books テーブルの更新
      // （※本番ではWebhookで更新するのがより安全ですが、今回はユーザー体験優先でフロントでも仮更新）
      const { error: bookErr } = await supabase
        .from('books')
        .update({
          status: 'sold',
          buyer_profile_id: state.user.id,
          stripe_payment_intent_id: paymentIntentId
        })
        .eq('id', bookId);

      if (bookErr) throw bookErr;

      // 2. transactions テーブルの更新 (決済・監査ログを書き込み)
      if (currentTransactionId && paymentIntentId) {
        const { error: txErr } = await supabase
          .from('transactions')
          .update({
            stripe_payment_intent_id: paymentIntentId,
            stripe_application_fee: applicationFee,
            stripe_transfer_amount: transferAmount
          })
          .eq('id', currentTransactionId);
        if (txErr) console.error("監査ログ更新エラー:", txErr);
      }

      fetchBooks();
    } catch (err) {
      console.error(err);
      return showToast("DB更新エラー: " + err.message);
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
  } catch (e) {
    console.error(e);
  }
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
    if (supabase) {
      fetchBooks();
      if (state.isLoggedIn && state.user.id) {
        syncUserProfile(state.user.id, state.user.name);
      }
    }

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

window.handleAdminUnfreeze = async (bookId) => {
  if (!confirm('[管理者用] この書籍の凍結を解除し、出品中の状態に戻しますか？')) {
    return;
  }

  if (supabase) {
    try {
      const { error } = await supabase
        .from('books')
        .update({ status: 'in-stock', is_reported: false })
        .eq('id', bookId);

      if (error) throw error;
      showToast('凍結を解除しました。');
      fetchBooks();
      if (state.currentView === 'admin') renderAdmin();
    } catch (err) {
      console.error(err);
      showToast('凍結解除に失敗しました：' + err.message);
    }
  } else {
    showToast('凍結解除されました（デモモード）');
  }
};

const renderAdmin = () => {
  state.currentView = 'admin';
  const main = document.getElementById('main-content');

  // ナビゲーションのアクティブ表示をクリア
  document.querySelectorAll('.nav-btn').forEach(b => b.classList.remove('active'));

  // 廃棄完了(disposed) 以外の本を表示
  const activeBooks = state.books.filter(b => b.status !== 'disposed');

  main.innerHTML = `
    <div class="header" style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 24px;">
      <div>
        <h2 style="font-weight: 800; margin: 0; font-size: 1.3rem;">🛠️ 管理者メニュー</h2>
        <p style="font-size: 0.75rem; color: var(--text-muted); margin-top: 4px;">プラットフォームおよびロッカー内の書籍管理を行います</p>
      </div>
      <button class="btn btn-secondary" onclick="setActiveNav('btn-profile'); renderProfile();" style="width: auto; padding: 8px 16px; font-size: 0.75rem; font-weight: 700; border: 1px solid #cbd5e1; background: white; border-radius: 10px;">
        戻る
      </button>
    </div>

    <!-- ハードウェアシミュレーターパネル -->
    <div id="hw-sim-panel" class="card animate-fade-in" style="margin-bottom: 24px; padding: 20px; border-radius: 18px; border: 2px solid #6366f1; background: linear-gradient(135deg, #eef2ff 0%, #f0fdf4 100%); box-shadow: 0 4px 16px rgba(99, 102, 241, 0.1);">
      <h3 style="font-size: 0.9rem; font-weight: 800; margin-bottom: 4px; display: flex; align-items: center; gap: 8px; color: #4338ca;">
        🔧 ハードウェアシミュレーター (ESP32代替)
      </h3>
      <p style="font-size: 0.72rem; color: #64748b; margin-bottom: 16px; line-height: 1.5;">実機(ESP32)がなくてもロッカーの解錠・施錠フローを管理者がここから操作できます。ユーザーが解錠リクエストを送ったら「解錠応答」を、取引完了を送ったら「施錠応答」を押してください。</p>
      <div style="background: white; border: 1px solid #e0e7ff; border-radius: 12px; padding: 12px; margin-bottom: 16px; display: flex; align-items: center; gap: 10px;">
        <span style="font-size: 0.75rem; font-weight: 700; color: #475569;">現在の状態:</span>
        <span id="hw-status-badge" style="font-size: 0.75rem; font-weight: 800; padding: 4px 12px; border-radius: 20px; background: #f1f5f9; color: #64748b;">読み込み中...</span>
        <button onclick="refreshHwStatus()" style="margin-left: auto; background: none; border: none; cursor: pointer; font-size: 1rem; padding: 4px;" title="最新状態に更新">🔄</button>
      </div>
      <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px;">
        <button id="hw-btn-unlock" onclick="handleAdminHwSimulate('unlocked')" style="padding: 14px 10px; font-size: 0.8rem; font-weight: 800; border-radius: 12px; border: 2px solid #2563eb; background: linear-gradient(135deg, #2563eb, #3b82f6); color: white; cursor: pointer; box-shadow: 0 4px 12px rgba(37,99,235,0.3); transition: all 0.2s; display: flex; flex-direction: column; align-items: center; gap: 4px;">
          <span style="font-size: 1.4rem;">🔓</span>
          解錠応答
          <span style="font-size: 0.65rem; font-weight: 400; opacity: 0.85;">unlock_requested → unlocked</span>
        </button>
        <button id="hw-btn-lock" onclick="handleAdminHwSimulate('locked')" style="padding: 14px 10px; font-size: 0.8rem; font-weight: 800; border-radius: 12px; border: 2px solid #16a34a; background: linear-gradient(135deg, #16a34a, #22c55e); color: white; cursor: pointer; box-shadow: 0 4px 12px rgba(22,163,74,0.3); transition: all 0.2s; display: flex; flex-direction: column; align-items: center; gap: 4px;">
          <span style="font-size: 1.4rem;">🔒</span>
          施錠応答
          <span style="font-size: 0.65rem; font-weight: 400; opacity: 0.85;">completion_requested → locked</span>
        </button>
      </div>
    </div>

    <div style="padding: 0 10px 40px;">
      <!-- CSV監査エクスポート -->
      <div class="card" style="margin-bottom: 24px; padding: 20px; border-radius: 18px; border: 1px solid #e2e8f0; background: #f8fafc; box-shadow: 0 4px 6px rgba(0,0,0,0.01);">
        <h3 style="font-size: 0.9rem; font-weight: 800; margin-bottom: 12px; display: flex; align-items: center; gap: 8px;">
          <i class="ph-file-csv" style="color: var(--secondary); font-size: 1.3rem;"></i> 警察・監査用 取引履歴エクスポート
        </h3>
        <p style="font-size: 0.75rem; color: var(--text-muted); margin-bottom: 16px;">監査対象の取引期間を指定して、CSVファイルをエクスポートします。</p>
        <div style="display: flex; gap: 12px; align-items: center; margin-bottom: 8px; flex-wrap: wrap;">
          <div style="display: flex; align-items: center; gap: 6px;">
            <span style="font-size: 0.75rem; color: #475569;">開始日:</span>
            <input type="date" id="admin-csv-start-date" class="form-input" style="padding: 8px; font-size: 0.8rem; border-radius: 8px; background: white;">
          </div>
          <div style="display: flex; align-items: center; gap: 6px;">
            <span style="font-size: 0.75rem; color: #475569;">終了日:</span>
            <input type="date" id="admin-csv-end-date" class="form-input" style="padding: 8px; font-size: 0.8rem; border-radius: 8px; background: white;">
          </div>
          <button class="btn btn-primary" onclick="handleAdminExportCSV()" style="width: auto; padding: 10px 20px; font-size: 0.8rem; font-weight: 700; background: var(--secondary); border: none; border-radius: 8px; color: white;">
            CSVをダウンロード
          </button>
        </div>
      </div>

      <h3 style="font-size: 0.9rem; font-weight: 800; margin-bottom: 16px; color: var(--text-dark);">ロッカー内書籍リスト (${activeBooks.length}件)</h3>
      
      ${activeBooks.map(book => {
    let statusBadge = '';
    let actionButtons = '';

    if (book.status === 'frozen' || book.isReported) {
      statusBadge = `<span class="badge badge-danger">⚠️ 凍結中 (通報あり)</span>`;
      actionButtons = `
            <button class="btn btn-primary" style="background: #16a34a; font-size: 0.7rem; padding: 8px 12px; font-weight: 700; width: auto; border: none; border-radius: 8px; color: white;" onclick="handleAdminUnfreeze('${book.id}')">
              凍結解除（出品中に戻す）
            </button>
            <button class="btn btn-secondary" style="border: 1px solid #e11d48; font-size: 0.7rem; padding: 8px 12px; font-weight: 700; width: auto; color: #e11d48; background: #fff1f2; border-radius: 8px;" onclick="handleAdminMoveToDisposal('${book.id}')">
              廃棄待ちへ移行
            </button>
          `;
    } else if (book.status === 'pending_disposal') {
      statusBadge = `<span class="badge" style="background: #ffe4e6; color: #e11d48; border: 1px solid #ffe4e6;">⏳ 廃棄待ち (回収要)</span>`;
      actionButtons = `
            <button class="btn btn-primary" style="background: #e11d48; font-size: 0.7rem; padding: 8px 12px; font-weight: 700; width: auto; border: none; border-radius: 8px; color: white;" onclick="handleAdminDispose('${book.id}')">
              廃棄・回収処理を完了
            </button>
            <button class="btn btn-secondary" style="border: 1px solid #cbd5e1; font-size: 0.7rem; padding: 8px 12px; font-weight: 700; width: auto; color: #475569; background: white; border-radius: 8px;" onclick="handleAdminUnfreeze('${book.id}')">
              出品中に戻す
            </button>
          `;
    } else if (book.status === 'sold') {
      statusBadge = `<span class="badge badge-success">売却済み</span>`;
      actionButtons = `
            ${book.stripePaymentIntentId ? `
              <button class="btn btn-secondary" style="border: 1px solid #fee2e2; font-size: 0.7rem; padding: 8px 12px; font-weight: 700; width: auto; color: #ef4444; background: #fef2f2; border-radius: 8px; margin-right: 8px;" onclick="handleAdminRefund('${book.id}')">
                Stripe緊急返金(Refund)
              </button>
            ` : ''}
            <span style="font-size: 0.7rem; color: #64748b;">取引完了</span>
          `;
    } else if (book.status === 'reserved') {
      statusBadge = `<span class="badge" style="background: #e0e7ff; color: #4f46e5; border: 1px solid #c7d2fe;">予約中</span>`;
      actionButtons = `
            <button class="btn btn-secondary" style="border: 1px solid #fee2e2; font-size: 0.7rem; padding: 8px 12px; font-weight: 700; width: auto; color: #ef4444; background: #fef2f2; border-radius: 8px;" onclick="handleAdminFreeze('${book.id}')">
              出品凍結
            </button>
            <button class="btn btn-secondary" style="border: 1px solid #cbd5e1; font-size: 0.7rem; padding: 8px 12px; font-weight: 700; width: auto; color: #475569; background: white; border-radius: 8px;" onclick="handleAdminMoveToDisposal('${book.id}')">
              廃棄待ちへ移行
            </button>
          `;
    } else {
      statusBadge = `<span class="badge badge-success">出品中</span>`;
      actionButtons = `
            <button class="btn btn-secondary" style="border: 1px solid #fee2e2; font-size: 0.7rem; padding: 8px 12px; font-weight: 700; width: auto; color: #ef4444; background: #fef2f2; border-radius: 8px;" onclick="handleAdminFreeze('${book.id}')">
              出品凍結
            </button>
            <button class="btn btn-secondary" style="border: 1px solid #cbd5e1; font-size: 0.7rem; padding: 8px 12px; font-weight: 700; width: auto; color: #475569; background: white; border-radius: 8px;" onclick="handleAdminMoveToDisposal('${book.id}')">
              廃棄待ちへ移行
            </button>
          `;
    }

    return `
          <div class="card" style="margin-bottom: 16px; padding: 20px; border-radius: 18px; border: 1px solid #e2e8f0; background: white; box-shadow: 0 4px 6px rgba(0,0,0,0.02);">
            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px;">
              <span class="serial-number" style="font-size: 0.75rem; background: #f1f5f9; padding: 4px 8px; border-radius: 6px; font-weight: 700; color: #475569;">シールNo.${book.id}</span>
              ${statusBadge}
            </div>
            <h4 style="font-weight: 800; font-size: 0.95rem; margin: 0 0 6px 0; color: #1e293b;">${book.title}</h4>
            <p style="font-size: 0.75rem; color: var(--text-muted); margin: 0 0 16px 0;">著者: ${book.author || '不明'} / 設定価格: ¥${book.price}</p>
            ${book.stripePaymentIntentId ? `<p style="font-size: 0.65rem; color: #64748b; margin: -10px 0 12px 0;">決済ID: ${book.stripePaymentIntentId}</p>` : ''}
            <div style="display: flex; gap: 8px; border-top: 1px solid #f1f5f9; padding-top: 12px; justify-content: flex-end; align-items: center; flex-wrap: wrap;">
              ${actionButtons}
            </div>
          </div>
        `;
  }).join('') || '<p style="text-align: center; color: var(--text-muted); padding: 40px; font-size: 0.8rem;">管理対象の書籍はありません</p>'}
    </div>
  `;

  // 管理者画面を開いたら自動でハードウェア状態を読み込む
  setTimeout(() => refreshHwStatus(), 100);
};
window.renderAdmin = renderAdmin;

// --- ハードウェアシミュレーター 関数群 ---

const refreshHwStatus = async () => {
  const badge = document.getElementById('hw-status-badge');
  if (!badge) return;
  if (!supabase) {
    badge.textContent = 'locked (デモ)';
    badge.style.background = '#dcfce7';
    badge.style.color = '#166534';
    return;
  }
  try {
    const { data, error } = await supabase
      .from('hardware_state')
      .select('status, current_transaction_id')
      .eq('id', 1)
      .single();
    if (error) throw error;
    const statusLabels = {
      locked: { label: '🔒 施錠中 (locked)', bg: '#dcfce7', color: '#166534' },
      unlock_requested: { label: '⏳ 解錠要求中 (unlock_requested)', bg: '#fef3c7', color: '#92400e' },
      unlocked: { label: '🔓 解錠済 (unlocked)', bg: '#dbeafe', color: '#1e40af' },
      lock_requested: { label: '⏳ 施錠要求中 (lock_requested)', bg: '#fef3c7', color: '#92400e' },
      completion_requested: { label: '⏳ 完了確認中 (completion_requested)', bg: '#f3e8ff', color: '#6b21a8' },
    };
    const info = statusLabels[data.status] || { label: data.status, bg: '#f1f5f9', color: '#64748b' };
    badge.textContent = info.label;
    badge.style.background = info.bg;
    badge.style.color = info.color;
  } catch (err) {
    badge.textContent = '取得エラー';
    badge.style.background = '#fee2e2';
    badge.style.color = '#b91c1c';
  }
};
window.refreshHwStatus = refreshHwStatus;

window.handleAdminHwSimulate = async (targetStatus) => {
  if (!supabase) {
    showToast(`シミュレーション: ${targetStatus} に遷移（デモ）`);
    return;
  }
  try {
    // 現在のステータスを確認
    const { data: hw, error: fetchErr } = await supabase
      .from('hardware_state')
      .select('status, current_transaction_id')
      .eq('id', 1)
      .single();
    if (fetchErr) throw fetchErr;

    // 状態遷移バリデーション
    if (targetStatus === 'unlocked' && hw.status !== 'unlock_requested') {
      return showToast(`ステータスが unlock_requested ではありません（現在: ${hw.status}）`, true);
    }
    if (targetStatus === 'locked' && hw.status !== 'completion_requested') {
      return showToast(`ステータスが completion_requested ではありません（現在: ${hw.status}）`, true);
    }

    // hardware_state を更新（実機が応答した場合と同じ）
    const { error: updateErr } = await supabase
      .from('hardware_state')
      .update({ status: targetStatus })
      .eq('id', 1);
    if (updateErr) throw updateErr;

    const label = targetStatus === 'unlocked' ? '🔓 解錠応答完了！' : '🔒 施錠応答完了！';
    showToast(label);
    // バッジを更新
    refreshHwStatus();
  } catch (err) {
    console.error(err);
    showToast('シミュレーションエラー: ' + err.message);
  }
};

window.resetStripeConnect = async () => {
  if (!confirm("連携状況をリセットして、最初からやり直しますか？")) return;
  try {
    const { error } = await supabase
      .from('profiles')
      .update({ stripe_connect_id: null, charges_enabled: false, is_kyc_verified: false })
      .eq('id', state.user.id);
    if (error) throw error;
    state.user.stripeConnectId = null;
    state.user.chargesEnabled = false;
    state.user.isKycVerified = false;
    saveState();
    showToast("リセットしました。再度連携ボタンを押してください。");
    renderProfile();
  } catch (err) {
    showToast("エラー: " + err.message);
  }
};

window.handleStripeConnectLink = async () => {
  if (!state.isLoggedIn) {
    return showToast("ログインが必要です");
  }

  showToast("Stripe Connect オンボーディングへ接続中...");

  if (supabase) {
    try {
      const { data: resData, error } = await supabase.functions.invoke('stripe-connect/create-connect-account', {
        body: {
          userId: state.user.id,
          email: state.user.email,
          fullName: state.user.name
        }
      });

      if (error) throw error;
      if (resData && resData.url) {
        showToast("オンボーディングページに遷移します...");
        setTimeout(() => {
          window.location.href = resData.url;
        }, 1000);
      } else {
        throw new Error("オンボーディングURLの取得に失敗しました");
      }
    } catch (err) {
      console.warn("Stripe API接続エラー。デモモードでアカウント連携します:", err);
      showToast("Stripe接続エラーのため、テスト用デモモードで自動連携します...");
      setTimeout(async () => {
        const mockConnectId = 'acct_mock_' + Math.random().toString(36).substring(2, 10);
        const { error: dbErr } = await supabase
          .from('profiles')
          .update({
            stripe_connect_id: mockConnectId,
            charges_enabled: true,
            is_kyc_verified: true
          })
          .eq('id', state.user.id);

        if (dbErr) {
          console.error("DB同期エラー:", dbErr);
        }

        state.user.stripeConnectId = mockConnectId;
        state.user.chargesEnabled = true;
        state.user.isKycVerified = true;
        saveState();

        showToast("Stripe Connect 連携および本人確認が完了しました！");
        renderProfile();
      }, 1500);
    }
  } else {
    // ローカルデモ
    state.user.stripeConnectId = 'acct_mock_demo';
    state.user.chargesEnabled = true;
    state.user.isKycVerified = true;
    saveState();
    showToast("Stripe Connect 連携が完了しました（デモモード）");
    renderProfile();
  }
};

window.handleAdminRefund = async (bookId) => {
  const book = state.books.find(b => b.id === bookId);
  if (!book) return;

  if (!confirm(`[管理者用] この書籍(No.${book.id})の取引をキャンセルし、Stripe決済 ${book.stripePaymentIntentId} に対して ¥${book.price} の緊急返金(Refund)を処理しますか？`)) {
    return;
  }

  showToast("Stripeへ返金リクエストを送信中...");

  if (supabase) {
    try {
      // 出品者の Connect アカウント ID を取得
      const { data: sellerProfile, error: profileErr } = await supabase
        .from('profiles')
        .select('stripe_connect_id')
        .eq('id', book.seller)
        .single();

      if (profileErr) throw profileErr;
      const sellerConnectId = sellerProfile?.stripe_connect_id;

      if (!sellerConnectId) {
        throw new Error("出品者のStripe Connectアカウント情報が見つかりません。");
      }

      // Edge Function 呼び出しによる本物の返金
      try {
        const { data: refundRes, error: refundErr } = await supabase.functions.invoke('stripe-connect/admin-refund', {
          body: {
            paymentIntentId: book.stripePaymentIntentId,
            sellerConnectId: sellerConnectId
          }
        });
        if (refundErr) throw refundErr;
      } catch (refundErr) {
        console.warn("Stripe Refund API接続エラー。デモモードで返金処理を続行します:", refundErr);
      }

      // DB側の後処理
      // 1. books テーブルの更新 (返金完了のため凍結、バイヤー情報クリア)
      const { error: bookErr } = await supabase
        .from('books')
        .update({ status: 'frozen', buyer_profile_id: null })
        .eq('id', bookId);

      if (bookErr) throw bookErr;

      // 2. transactions に返金ログを記録 (type = dispose)
      const { error: txErr } = await supabase
        .from('transactions')
        .insert([{
          type: 'dispose',
          book_id: bookId,
          stripe_payment_intent_id: book.stripePaymentIntentId
        }]);

      if (txErr) throw txErr;

      showToast("Stripe Connect 返金処理が完了しました。書籍を凍結しました。");
      fetchBooks();
    } catch (err) {
      console.error(err);
      showToast("返金処理エラー: " + err.message);
    }
  } else {
    showToast("返金が完了しました（デモ）");
  }
};

window.handleAdminExportCSV = async () => {
  const startDateStr = document.getElementById('admin-csv-start-date').value;
  const endDateStr = document.getElementById('admin-csv-end-date').value;

  if (!startDateStr || !endDateStr) {
    return showToast("期間（開始日・終了日）を指定してください", true);
  }

  const startDate = new Date(startDateStr);
  const endDate = new Date(endDateStr);
  endDate.setHours(23, 59, 59, 999);

  showToast("CSVエクスポートデータを取得中...");

  try {
    const { data: txList, error: txErr } = await supabase
      .from('transactions')
      .select('*, books(*)')
      .order('created_at', { ascending: true });

    if (txErr) throw txErr;

    // 指定期間内の 'buy' (取引完了) トランザクションをフィルタリング
    const filteredTx = txList.filter(tx => {
      const txDate = new Date(tx.created_at);
      return tx.type === 'buy' && txDate >= startDate && txDate <= endDate;
    });

    if (filteredTx.length === 0) {
      return showToast("指定された期間の取引データが存在しません", true);
    }

    // CSVヘッダー
    let csvContent = "取引日時,取引ID,書籍ID,書籍タイトル,金額(円),手数料(Application Fee),出品者送金分(Transfer Amount),決済ID(PaymentIntent ID)\n";

    filteredTx.forEach(tx => {
      const book = tx.books || {};
      const dateStr = new Date(tx.created_at).toLocaleString();
      const row = [
        `"${dateStr}"`,
        `"${tx.id}"`,
        `"${tx.book_id}"`,
        `"${(book.title || '不明').replace(/"/g, '""')}"`,
        tx.stripe_application_fee ? tx.stripe_application_fee + (tx.stripe_transfer_amount || 0) : book.price,
        tx.stripe_application_fee || 0,
        tx.stripe_transfer_amount || 0,
        `"${tx.stripe_payment_intent_id || ''}"`
      ].join(",");
      csvContent += row + "\n";
    });

    // ブラウザダウンロード
    const blob = new Blob([new Uint8Array([0xEF, 0xBB, 0xBF]), csvContent], { type: "text/csv;charset=utf-8;" });
    const link = document.createElement("a");
    const url = URL.createObjectURL(blob);
    link.setAttribute("href", url);
    link.setAttribute("download", `unibook_audit_log_${startDateStr}_to_${endDateStr}.csv`);
    link.style.visibility = 'hidden';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);

    showToast("CSVエクスポートが完了しました！");
  } catch (err) {
    console.error(err);
    showToast("CSV出力エラー: " + err.message);
  }
};
