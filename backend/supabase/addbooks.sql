-- 1. ハードウェアの状態を管理するテーブル (レコードは常に1つだけ)
CREATE TABLE hardware_state (
  id INT PRIMARY KEY,
  status TEXT NOT NULL CHECK (status IN ('locked', 'unlock_requested', 'unlocked', 'lock_requested')),
  current_transaction_id UUID
);

-- 初期状態として「施錠中」を1行だけ追加
INSERT INTO hardware_state (id, status) VALUES (1, 'locked');

-- 2. 取引履歴を管理するテーブル
CREATE TABLE transactions (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  type TEXT NOT NULL CHECK (type IN ('sell', 'buy')),
  book_id TEXT NOT NULL,
  before_image_url TEXT,
  after_image_url TEXT,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- 3. セキュリティ制限（RLS）の無効化（デモ用）
ALTER TABLE hardware_state DISABLE ROW LEVEL SECURITY;
ALTER TABLE transactions DISABLE ROW LEVEL SECURITY;

-- 4. 本の在庫を管理するテーブル
CREATE TABLE books (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  author TEXT,
  price INT NOT NULL,
  has_marking TEXT DEFAULT 'none',
  damage TEXT DEFAULT 'none',
  description TEXT,
  status TEXT DEFAULT 'in-stock',
  seller TEXT,
  buyer TEXT,
  reserved_at TIMESTAMP WITH TIME ZONE,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);
ALTER TABLE books DISABLE ROW LEVEL SECURITY;

-- 5. ダミーデータの追加
INSERT INTO books (id, title, author, price, has_marking, damage, description, status) VALUES
('001', '微分積分学の基礎', '東工太郎', 1500, 'few', 'none', '数式部分に少しマーカーがありますが綺麗です。', 'in-stock'),
('002', '基礎物理学', '理工花子', 1200, 'none', 'few', '表紙に少しスレがありますが中身は問題ありません。', 'in-stock'),
('003', 'プログラミング言語C', '情報次郎', 800, 'yes', 'yes', '授業でがっつり使ったので書き込み多いです。', 'in-stock'),
('004', '線形代数入門', '数理三郎', 2000, 'none', 'none', 'ほぼ新品です。', 'in-stock'),
('005', '力学', '物理史郎', 1000, 'few', 'none', '付箋を貼っていた跡が少しあります。', 'in-stock');
