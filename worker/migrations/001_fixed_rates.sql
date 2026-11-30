-- v1.1：帳本固定匯率
-- 現在 schema.sql 已經有 fixed_rates 欄位，舊資料庫也會由 Worker 的 ensureSchema 自動補上，
-- 不需要再手動執行這個檔案（在新資料庫執行 ALTER TABLE 會因為欄位已存在而失敗）。
SELECT 1;
