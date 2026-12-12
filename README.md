<<<<<<< HEAD
# VITAL AI

VITAL AI is a heart-health review dashboard with doctor and patient accounts. The Python backend stores user accounts and patient records in MySQL. Excel is only an optional import/export format; it is not the primary database.

## Local setup

1. Install Python and MySQL, then create the database and tables by running `schema.sql` in your MySQL client.
2. Create a least-privilege MySQL application user with access to the `vital_ai` database. For a local `DB_HOST=127.0.0.1` setup, run this in MySQL with a unique password:

   ```sql
   CREATE USER 'vital_ai_app'@'127.0.0.1' IDENTIFIED BY 'choose-a-unique-password';
   GRANT SELECT, INSERT, UPDATE, DELETE ON vital_ai.* TO 'vital_ai_app'@'127.0.0.1';
   ```

   Do not use the MySQL root account for the app. For a remote MySQL server, use a trusted CA certificate and set `DB_SSL_CA` to its path. Remote connections fail closed without this certificate; the app verifies both the certificate chain and server hostname.
3. Create and activate a virtual environment, then install dependencies:

   ```powershell
   py -m venv .venv
   .\.venv\Scripts\Activate.ps1
   pip install -r requirements.txt
   ```

4. Copy `.env.example` to `.env`. Set the MySQL connection values, a unique `FLASK_SECRET_KEY`, and a private `DOCTOR_INVITE_CODE`. Leave `DB_SSL_CA` blank only for a local loopback database; for a remote database, set it to the trusted CA certificate file. Generate random values with:

   ```powershell
   py -c "import secrets; print(secrets.token_urlsafe(48))"
   ```

   Keep `.env` private; it is excluded from Git. The browser never connects directly to MySQL and never receives database credentials. Set `SESSION_COOKIE_SECURE=0` only for local HTTP development. Use `1` behind HTTPS.

5. Start the local server and open the address shown below:

   ```powershell
   py server.py
   ```

   Browse to `http://127.0.0.1:5000`.

## Account and record flow

- The public dashboard opens first and contains no patient records. Use **Profile / Sign in** to access the login and registration form. Patient records and reports are private and require authentication.
- Doctor registration requires the server-side `DOCTOR_INVITE_CODE`; the database constraint allows exactly one doctor account.
- A doctor creates a patient record with **Patient check-in** or imports a CSV/Excel dataset into MySQL. The CSV importer supports the `Blood_glucose`, `HbA1C`, `Systolic_BP`, `Diastolic_BP`, `LDL`, `HDL`, `Triglycerides`, `Haemoglobin`, `MCV`, and `Condition` columns in `health_markers_cleaned.csv.csv`. It generates neutral, doctor-scoped record IDs because the file contains no patient IDs or names; missing age and sex remain unknown. Condition labels are stored as supplied and are not treated as heart-disease outcomes. Reports can show descriptive marker medians grouped by those labels, but cannot infer causes or future heart disease. Doctors can access only records assigned to their account by creation or import.
- If the previous version saved a dataset in browser storage, an authorized doctor can import it from **MySQL database** settings. The old browser copy is removed only after the MySQL import succeeds.
- The doctor generates a one-time registration code for the patient and shares it through an approved clinic channel. Codes expire after seven days and are stored as hashes.
- Patient registration requires both the assigned patient ID and that one-time code. The backend enforces that patient accounts can read only their linked record.
- Login uses server-side password hashes and sessions, CSRF protection, secure cookie options, and rate limits. Database credentials are never sent to the browser.
- The VITAL assistant responds in Hinglish, understands common English/Roman-Hindi requests, and searches only records available to the signed-in account. If a record is not available, it says so without exposing other patients' records. Replies can be spoken using an installed female Hindi/Indian voice when the browser provides one; voice output is opt-in.
- Existing databases created before the single-doctor change must first be reduced to one doctor account, then upgraded with `migrations/001_single_doctor.sql`.

## Exploratory Condition-label model

The app loads the saved Extra Trees classifier and predicts the CSV's supplied `Condition` label from the nine numeric biomarker columns when a patient record is opened. The detail view compares the patient's values with report medians for the predicted label and, when available, compares the prediction with the record's supplied label. The prediction endpoint is served by Flask; use `http://127.0.0.1:5000`, not a static file server. The CSV is served at `health_markers_cleaned.csv.csv`.

The classifier predicts the dataset-provided classes (Anemia, Diabetes, Fit, High_Cholesterol, and Hypertension). These labels are not independently verified diagnoses or heart-disease outcomes. The saved metrics use a held-out split from the same CSV, so they show only how well the model reproduces those labels within this dataset—not independent or clinical validation. Predictions are exploratory and must not be used for diagnosis, treatment, triage, or medical decisions.

```powershell
py -m venv .venv-model
.\.venv-model\Scripts\python.exe -m pip install -r requirements-model.txt
.\.venv-model\Scripts\python.exe train_condition_model.py --input "C:\path\to\health_markers_cleaned.csv"
```

Only load model bundles from trusted sources; joblib model files use Python object serialization.

## Deployment and clinical-use warning

This project is a prototype, not a certified clinical system. Before any real patient information is used, obtain an appropriate security and privacy review and implement the required operational controls, including HTTPS, database encryption at rest, a shared production rate-limit store (for example Redis via `RATE_LIMIT_STORAGE_URI`), database backups, audit logging, monitoring, account recovery, and applicable healthcare compliance safeguards. The default in-memory rate limiter is intended only for local development. Do not expose Flask's development server directly to the internet.

The dashboard's biomarker flags are review prompts, not diagnoses or validated heart-disease predictions. The assistant uses local rule-based responses rather than a medical diagnosis model. Voice recognition may use the browser's speech service; use fictional or de-identified data only.
=======
# VitalsAI
hackathon project
>>>>>>> 0a3c71e0befb5b3d7f351ad4eecc01eae00e87b0
