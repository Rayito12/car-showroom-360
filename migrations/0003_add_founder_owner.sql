-- Add founder personal email (Resend account owner) as authorized owner on default tenant
INSERT OR IGNORE INTO users (
  id,
  tenant_id,
  email,
  role
) VALUES (
  'user-founder-lucapc94',
  'tenant-madrid-ocasion-vo',
  'lucapc94@gmail.com',
  'owner'
);
