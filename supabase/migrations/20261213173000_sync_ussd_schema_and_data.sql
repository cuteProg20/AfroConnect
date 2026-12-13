-- Sync Supabase schema and seed data with USSD flows and extended session timeout

-- 1. Extend ussd_sessions with expires_at (15-minute session timeout)
ALTER TABLE ussd_sessions
  ADD COLUMN IF NOT EXISTS expires_at timestamptz DEFAULT (now() + interval '15 minutes');

UPDATE ussd_sessions
SET expires_at = COALESCE(updated_at, now()) + interval '15 minutes'
WHERE expires_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_ussd_sessions_expires_at ON ussd_sessions(expires_at);

CREATE OR REPLACE FUNCTION refresh_ussd_session_expiry()
RETURNS TRIGGER AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        NEW.expires_at = COALESCE(NEW.expires_at, now() + interval '15 minutes');
    ELSIF NEW.expires_at IS NOT DISTINCT FROM OLD.expires_at THEN
        NEW.expires_at = now() + interval '15 minutes';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS refresh_ussd_sessions_expiry ON ussd_sessions;
CREATE TRIGGER refresh_ussd_sessions_expiry
  BEFORE INSERT OR UPDATE ON ussd_sessions
  FOR EACH ROW
  EXECUTE FUNCTION refresh_ussd_session_expiry();

-- 2. Normalize existing market_prices locations so they include region names used by USSD
UPDATE market_prices SET market_location = 'Soko la Kariakoo, Dar es Salaam' WHERE market_location = 'Soko la Kariakoo';
UPDATE market_prices SET market_location = 'Soko la Tandale, Dar es Salaam'  WHERE market_location = 'Soko la Tandale';
UPDATE market_prices SET market_location = 'Soko la Buguruni, Dar es Salaam' WHERE market_location = 'Soko la Buguruni';
UPDATE market_prices SET market_location = 'Soko la Ilala, Dar es Salaam'    WHERE market_location = 'Soko la Ilala';
UPDATE market_prices SET market_location = 'Soko la Mwenge, Dar es Salaam'   WHERE market_location = 'Soko la Mwenge';
UPDATE market_prices SET market_location = 'Soko la Temeke, Dar es Salaam'   WHERE market_location = 'Soko la Temeke';
UPDATE market_prices SET market_location = 'Soko la Moshi, Kilimanjaro'      WHERE market_location = 'Soko la Moshi';

-- 3. Ensure all USSD crops (Mahindi, Mpunga, Maharage, Alizeti) have market_prices across USSD regions
INSERT INTO market_prices (crop_type, price, currency, market_location, quality_grade, price_change)
SELECT v.crop_type, v.price, 'TSh', v.market_location, v.quality_grade, v.price_change
FROM (VALUES
  ('Mahindi',  1100, 'Soko Kuu la Dodoma, Dodoma',            'Daraja la Juu',     2.0),
  ('Mahindi',  1150, 'Soko la Morogoro, Morogoro',            'Daraja la Juu',     3.0),
  ('Mahindi',  1250, 'Soko la Mwanza, Mwanza',                'Daraja la Wastani', 1.5),
  ('Mahindi',  1180, 'Soko la Arusha, Arusha',                'Daraja la Juu',     4.0),
  ('Mahindi',  1050, 'Soko la Mbeya, Mbeya',                  'Daraja la Juu',     0.0),
  ('Mahindi',  1220, 'Soko la Moshi, Kilimanjaro',            'Daraja la Juu',     2.5),
  ('Mahindi',  1200, 'Soko la Tanga, Tanga',                  'Daraja la Wastani', 1.0),
  ('Mahindi',  1300, 'Soko la Mtwara, Mtwara',                'Daraja la Juu',     3.5),
  ('Mahindi',  1080, 'Soko la Iringa, Iringa',                'Daraja la Juu',     1.0),

  ('Mpunga',   2400, 'Soko Kuu la Dodoma, Dodoma',            'Daraja la Juu',     2.0),
  ('Mpunga',   2300, 'Soko la Morogoro, Morogoro',            'Daraja la Juu',     3.0),
  ('Mpunga',   2500, 'Soko la Tandale, Dar es Salaam',        'Daraja la Juu',     0.0),
  ('Mpunga',   2250, 'Soko la Mwanza, Mwanza',                'Daraja la Wastani', 1.5),
  ('Mpunga',   2450, 'Soko la Arusha, Arusha',                'Daraja la Juu',     2.0),
  ('Mpunga',   2200, 'Soko la Mbeya, Mbeya',                  'Daraja la Juu',     1.0),
  ('Mpunga',   2550, 'Soko la Moshi, Kilimanjaro',            'Daraja la Juu',     2.5),
  ('Mpunga',   2350, 'Soko la Tanga, Tanga',                  'Daraja la Wastani', 0.5),
  ('Mpunga',   2400, 'Soko la Mtwara, Mtwara',                'Daraja la Juu',     1.5),
  ('Mpunga',   2300, 'Soko la Iringa, Iringa',                'Daraja la Juu',     1.0),

  ('Maharage', 3600, 'Soko Kuu la Dodoma, Dodoma',            'Daraja la Juu',     4.0),
  ('Maharage', 3700, 'Soko la Morogoro, Morogoro',            'Daraja la Juu',     3.0),
  ('Maharage', 3500, 'Soko la Mwanza, Mwanza',                'Daraja la Wastani', 2.0),
  ('Maharage', 3650, 'Soko la Arusha, Arusha',                'Daraja la Juu',     5.0),
  ('Maharage', 3400, 'Soko la Mbeya, Mbeya',                  'Daraja la Juu',     1.0),
  ('Maharage', 3750, 'Soko la Moshi, Kilimanjaro',            'Daraja la Juu',     3.0),
  ('Maharage', 3800, 'Soko la Tanga, Tanga',                  'Daraja la Wastani', 2.0),
  ('Maharage', 3900, 'Soko la Mtwara, Mtwara',                'Daraja la Juu',     4.0),
  ('Maharage', 3450, 'Soko la Iringa, Iringa',                'Daraja la Juu',     1.5),

  ('Alizeti',  2600, 'Soko Kuu la Dodoma, Dodoma',            'Daraja la Juu',     5.0),
  ('Alizeti',  2700, 'Soko la Morogoro, Morogoro',            'Daraja la Juu',     3.0),
  ('Alizeti',  2900, 'Soko la Kariakoo, Dar es Salaam',       'Daraja la Juu',     4.0),
  ('Alizeti',  2750, 'Soko la Mwanza, Mwanza',                'Daraja la Wastani', 2.0),
  ('Alizeti',  2800, 'Soko la Arusha, Arusha',                'Daraja la Juu',     3.5),
  ('Alizeti',  2650, 'Soko la Mbeya, Mbeya',                  'Daraja la Juu',     1.5),
  ('Alizeti',  2850, 'Soko la Moshi, Kilimanjaro',            'Daraja la Juu',     2.5),
  ('Alizeti',  2750, 'Soko la Tanga, Tanga',                  'Daraja la Wastani', 1.0),
  ('Alizeti',  2800, 'Soko la Mtwara, Mtwara',                'Daraja la Juu',     2.0),
  ('Alizeti',  2600, 'Soko la Iringa, Iringa',                'Daraja la Juu',     1.5)
) AS v(crop_type, price, market_location, quality_grade, price_change)
WHERE NOT EXISTS (
  SELECT 1
  FROM market_prices mp
  WHERE lower(mp.crop_type) = lower(v.crop_type)
    AND lower(mp.market_location) LIKE '%' || lower(trim(split_part(v.market_location, ',', 2))) || '%'
);

-- 4. Seed sample farmers for Mpunga and Alizeti so USSD orders have matching farmers
INSERT INTO farmers (name, phone, location, crop_type, farm_size) VALUES
  ('Bwana Salum', '+255712345011', 'Morogoro', 'Mpunga', '4 ekari'),
  ('Mama Neema',  '+255712345012', 'Dodoma',   'Alizeti', '6 ekari')
ON CONFLICT (phone) DO NOTHING;
