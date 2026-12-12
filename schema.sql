CREATE DATABASE IF NOT EXISTS vital_ai
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE vital_ai;

CREATE TABLE IF NOT EXISTS patients (
  patient_id VARCHAR(64) NOT NULL PRIMARY KEY,
  name VARCHAR(150) NOT NULL,
  payload JSON NOT NULL,
  registration_code_hash CHAR(64) NULL,
  registration_code_expires_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_patients_name (name)
);

CREATE TABLE IF NOT EXISTS users (
  user_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  email VARCHAR(254) NOT NULL UNIQUE,
  display_name VARCHAR(150) NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  role ENUM('doctor', 'patient') NOT NULL,
  doctor_slot TINYINT GENERATED ALWAYS AS (
    CASE WHEN role = 'doctor' THEN 1 ELSE NULL END
  ) STORED,
  patient_id VARCHAR(64) NULL UNIQUE,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_users_single_doctor (doctor_slot),
  CONSTRAINT fk_users_patient
    FOREIGN KEY (patient_id) REFERENCES patients(patient_id)
    ON UPDATE CASCADE
    ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS doctor_patient_access (
  doctor_user_id BIGINT UNSIGNED NOT NULL,
  patient_id VARCHAR(64) NOT NULL,
  granted_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (doctor_user_id, patient_id),
  INDEX idx_doctor_patient_access_patient (patient_id),
  CONSTRAINT fk_access_doctor
    FOREIGN KEY (doctor_user_id) REFERENCES users(user_id)
    ON DELETE CASCADE,
  CONSTRAINT fk_access_patient
    FOREIGN KEY (patient_id) REFERENCES patients(patient_id)
    ON UPDATE CASCADE
    ON DELETE CASCADE
);
