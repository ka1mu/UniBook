-- 既存のテーブルをクリーンに削除（依存関係順）
DROP TABLE IF EXISTS transactions CASCADE;
DROP TABLE IF EXISTS books CASCADE;
DROP TABLE IF EXISTS profiles CASCADE;
DROP TABLE IF EXISTS hardware_state CASCADE;

-- 1. ハードウェアの状態を管理するテーブル (レコードは常に1つだけ)
CREATE TABLE hardware_state (
  id INT PRIMARY KEY,
  status TEXT NOT NULL CHECK (status IN ('locked', 'unlock_requested', 'unlocked', 'lock_requested', 'completion_requested')),
  current_transaction_id UUID
);

-- 初期状態として「施錠中」を1行だけ追加
INSERT INTO hardware_state (id, status) VALUES (1, 'locked');

-- 2. プロファイル・本人確認（KYC）テーブル
CREATE TABLE profiles (
  id TEXT PRIMARY KEY, -- Google sub ID等の文字列に対応
  full_name TEXT NOT NULL,
  phone_number TEXT,
  stripe_customer_id TEXT,
  stripe_connect_id TEXT, -- Stripe Connect アカウントID
  charges_enabled BOOLEAN DEFAULT FALSE, -- Stripe Connect本人確認ステータス
  is_kyc_verified BOOLEAN DEFAULT FALSE,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);
ALTER TABLE profiles DISABLE ROW LEVEL SECURITY;

-- 3. 本の在庫を管理するテーブル
CREATE TABLE books (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  author TEXT,
  price INT NOT NULL, -- 販売価格
  has_marking TEXT DEFAULT 'none',
  damage TEXT DEFAULT 'none',
  description TEXT,
  status TEXT DEFAULT 'in-stock' CHECK (status IN ('in-stock', 'reserved', 'sold', 'pending_disposal', 'disposed', 'frozen')),
  seller_profile_id TEXT REFERENCES profiles(id),
  buyer_profile_id TEXT REFERENCES profiles(id),
  reserved_at TIMESTAMP WITH TIME ZONE, -- 予約された日時
  expiry_date TIMESTAMP WITH TIME ZONE DEFAULT (NOW() + INTERVAL '14 days'), -- 出品期限（デフォルト14日間）
  is_reported BOOLEAN DEFAULT FALSE, -- 盗品疑いなどの通報フラグ
  stripe_payment_intent_id TEXT, -- Stripe決済ID
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);
ALTER TABLE books DISABLE ROW LEVEL SECURITY;

-- 4. 取引履歴を管理するテーブル
CREATE TABLE transactions (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  type TEXT NOT NULL CHECK (type IN ('sell', 'buy', 'dispose', 'view')),
  book_id TEXT NOT NULL, -- 外部キー制約なし（viewタイプは共有ロッカー操作のため '000' を使用）
  before_image_url TEXT,
  after_image_url TEXT,
  stripe_payment_intent_id TEXT, -- Stripe決済ID
  stripe_application_fee INT, -- プラットフォーム手数料
  stripe_transfer_amount INT, -- 出品者送金額
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);
ALTER TABLE transactions DISABLE ROW LEVEL SECURITY;

-- 6. 初期ダミーデータの追加
-- ダミーのユーザープロファイルを作成
INSERT INTO profiles (id, full_name, phone_number, stripe_customer_id, stripe_connect_id, charges_enabled, is_kyc_verified) VALUES
('a0e0a0e0-a0e0-a0e0-a0e0-a0e0a0e0a0e1', 'テスト学生（出品者）', '090-1234-5678', 'cus_dummy123', 'acct_dummy123', true, true),
('a0e0a0e0-a0e0-a0e0-a0e0-a0e0a0e0a0e2', 'テスト学生（購入者）', '090-8765-4321', 'cus_dummy456', 'acct_dummy456', true, true),
('a0e0a0e0-a0e0-a0e0-a0e0-a0e0a0e0a0e3', '一般未認証ユーザー', NULL, NULL, NULL, false, false);

-- ダミー書籍データを追加
INSERT INTO books (id, title, author, price, has_marking, damage, description, status, seller_profile_id, expiry_date) VALUES
('001', '微分積分学の基礎', '東工太郎', 1500, 'few', 'none', '数式部分に少しマーカーがありますが綺麗です。', 'in-stock', 'a0e0a0e0-a0e0-a0e0-a0e0-a0e0a0e0a0e1', NOW() + INTERVAL '7 days'),
('002', '基礎物理学', '理工花子', 1200, 'none', 'few', '表紙に少しスレがありますが中身は問題ありません。', 'in-stock', 'a0e0a0e0-a0e0-a0e0-a0e0-a0e0a0e0a0e1', NOW() + INTERVAL '10 days'),
('003', 'プログラミング言語C', '情報次郎', 800, 'yes', 'yes', '授業でがっつり使ったので書き込み多いです。', 'in-stock', 'a0e0a0e0-a0e0-a0e0-a0e0-a0e0a0e0a0e1', NOW() - INTERVAL '1 day'), -- 期限切れ（廃棄待ち）
('004', '線形代数入門', '数理三郎', 2000, 'none', 'none', 'ほぼ新品です。', 'in-stock', 'a0e0a0e0-a0e0-a0e0-a0e0-a0e0a0e0a0e1', NOW() + INTERVAL '14 days'),
('005', '力学', '物理史郎', 1000, 'few', 'none', '付箋を貼っていた跡が少しあります。', 'in-stock', 'a0e0a0e0-a0e0-a0e0-a0e0-a0e0a0e0a0e1', NOW() + INTERVAL '3 days');
