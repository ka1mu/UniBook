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