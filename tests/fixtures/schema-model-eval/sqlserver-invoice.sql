-- Synthetic eval case: SQL Server, with a conditional change.
ALTER TABLE [dbo].[invoice] ADD [due_at] DATETIME2 NULL;
GO
ALTER TABLE [dbo].[invoice] ALTER COLUMN [number] NVARCHAR(20) NOT NULL;
GO
IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE name = 'paid_at' AND object_id = OBJECT_ID('dbo.invoice'))
  ALTER TABLE [dbo].[invoice] ADD [paid_at] DATETIME2 NULL;
GO
CREATE UNIQUE INDEX [invoice_number_ux] ON [dbo].[invoice] ([number]);
GO
