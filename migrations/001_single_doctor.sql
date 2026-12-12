-- Run only when upgrading a database created before the single-doctor constraint.
-- Ensure there is no more than one doctor account before applying this migration.
ALTER TABLE users
  ADD COLUMN doctor_slot TINYINT GENERATED ALWAYS AS (
    CASE WHEN role = 'doctor' THEN 1 ELSE NULL END
  ) STORED,
  ADD UNIQUE KEY uq_users_single_doctor (doctor_slot);
