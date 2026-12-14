-- Seed default tenant: Madrid Ocasión VO
INSERT OR IGNORE INTO tenants (
  id,
  slug,
  name,
  logo_url,
  accent_color,
  cta_label,
  cta_url,
  allowed_domains,
  subscription_status,
  max_car_slots
) VALUES (
  'tenant-madrid-ocasion-vo',
  'madrid-ocasion-vo',
  'Madrid Ocasión VO',
  '/logo-madridocasion.png',
  '#c8a24f',
  'Contactar / Pedir Prueba',
  'https://wa.me/34688824146?text=Hola%20Madrid%20Ocasi%C3%B3n%20VO',
  '["https://www.madridocasion.es","https://madridocasion.es"]',
  'active',
  25
);

INSERT OR IGNORE INTO users (
  id,
  tenant_id,
  email,
  role
) VALUES (
  'user-madrid-ocasion-owner',
  'tenant-madrid-ocasion-vo',
  'info@madridocasion.es',
  'owner'
);
