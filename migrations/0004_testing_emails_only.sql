-- Block info@madridocasion.es from receiving any magic-link emails during testing;
-- authorize only founder testing emails until market launch.
DELETE FROM users WHERE email = 'info@madridocasion.es';
DELETE FROM magic_links WHERE email = 'info@madridocasion.es';

INSERT OR IGNORE INTO users (
  id,
  tenant_id,
  email,
  role
) VALUES
  ('user-founder-lucapc94', 'tenant-madrid-ocasion-vo', 'lucapc94@gmail.com', 'owner'),
  ('user-founder-lucapc94-hotmail', 'tenant-madrid-ocasion-vo', 'lucapc94@hotmail.com', 'owner');
