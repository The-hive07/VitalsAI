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
- A doctor creates a patient record with **Patient check-in** or imports a CSV/Excel dataset into MySQL. The CSV importer supports the `Blood_glucose`, `HbA1C`, `Systolic_BP`, `Diastolic_BP`, `LDL`, `HDL`, `Triglycerides`, `Haemoglobin`, `MCV`, and `Condition` columns in `health_markers_cleaned.csv.csv`. It generates neutral, doctor-scoped record IDs because the file contains no patient IDs or names; missing age and sex remain unknown. Condition labels are stored as supplied and are not treated as heart-disease outcomes. Risk Analysis shows anonymous aggregate counts for selected biomarker review prompts, and patient details clearly state when heart-disease status cannot be determined while providing general, non-predictive context about supplied conditions. These summaries do not infer causation or predict future heart disease. Doctors can access only records assigned to their account by creation or import.
- If the previous version saved a dataset in browser storage, an authorized doctor can import it from **MySQL database** settings. The old browser copy is removed only after the MySQL import succeeds.
- The doctor generates a one-time registration code for the patient and shares it through an approved clinic channel. Codes expire after seven days and are stored as hashes.
- Patient registration requires both the assigned patient ID and that one-time code. The backend enforces that patient accounts can read only their linked record.
- Login uses server-side password hashes and sessions, CSRF protection, secure cookie options, and rate limits. Database credentials are never sent to the browser.
- The VITAL assistant supports Hinglish record queries. Its language selector makes rule-based reply text and speech use English or Hindi; Auto-detect keeps Hinglish for rule-based replies and lets Ollama follow the message language. Optional local Ollama replies are prompted to stay in the selected language. Ollama is opt-in and only receives the current general question; patient-record and safety-sensitive requests stay in the local rule-based assistant. The assistant is not a clinician and cannot diagnose or prescribe. Voice input/output is opt-in and uses the browser's available Hindi or English speech services. Voice output reads only the assistant's answer, prefers a female-sounding installed voice, and uses subtle pacing and pitch adjustments for warmer, more conversational delivery; urgent guidance stays measured. The final sound depends on the browser and device.
- Existing databases created before the single-doctor change must first be reduced to one doctor account, then upgraded with `migrations/001_single_doctor.sql`.

## Exploratory Condition-label model

The app loads the saved Extra Trees classifier and predicts the CSV's supplied `Condition` label from the nine numeric biomarker columns when a patient record is opened. The detail view compares the patient's values with report medians for the predicted label and, when available, compares the prediction with the record's supplied label. The prediction endpoint is served by Flask; use `http://127.0.0.1:5000`, not a static file server. The CSV is served at `health_markers_cleaned.csv.csv`.

The classifier predicts the dataset-provided classes (Anemia, Diabetes, Fit, High_Cholesterol, and Hypertension). These labels are not independently verified diagnoses or heart-disease outcomes. Training uses a stratified grouped holdout plus randomized hyperparameter search with five-fold cross-validation; the Advanced model mode displays aggregate, per-label, and confusion-matrix diagnostics. Because evaluation still uses this same CSV, metrics show only how well the model reproduces its supplied labels—not independent or clinical validation. No patient-level confidence or risk probability is displayed. Predictions are exploratory and must not be used for diagnosis, treatment, triage, or medical decisions.

## Optional local Ollama chat

Install Ollama on the same machine as the Flask server, start its local service, and pull the default model:

```powershell
ollama pull qwen2.5:3b
```

Set `OLLAMA_MODEL` in `.env` if you use a different local model. Advanced chat mode is off by default. It uses a pre-trained local model with a safety-focused prompt; this does not fine-tune the model or learn from patient records. When enabled, general questions are sent to `http://127.0.0.1:11434`; patient records are never attached automatically, and patient-specific, emergency, diagnosis, and medication questions stay with the rule-based replies. The model may still give incorrect information and is not validated for clinical use. Avoid entering names or identifying details.

```powershell
py -m venv .venv-model
.\.venv-model\Scripts\python.exe -m pip install -r requirements-model.txt
.\.venv-model\Scripts\python.exe train_condition_model.py --input "C:\path\to\health_markers_cleaned.csv"
```

Only load model bundles from trusted sources; joblib model files use Python object serialization.

## Deployment and clinical-use warning

This project is a prototype, not a certified clinical system. Before any real patient information is used, obtain an appropriate security and privacy review and implement the required operational controls, including HTTPS, database encryption at rest, a shared production rate-limit store (for example Redis via `RATE_LIMIT_STORAGE_URI`), database backups, audit logging, monitoring, account recovery, and applicable healthcare compliance safeguards. The default in-memory rate limiter is intended only for local development. Do not expose Flask's development server directly to the internet.

The dashboard's biomarker and history flags are review prompts, not diagnoses or validated heart-disease predictions. The Risk Analysis form accepts optional age, sex, tobacco use, family history, and previously diagnosed conditions: age 65 or older and selected factors can add a transparent review prompt, while sex is context only and does not affect flags. These prompts are not weighted into a probability or future heart-disease prediction. VITAL is a local rule-based health-information assistant: it can summarize authorized records, explain missing fields and review prompts, provide general term explanations, and help prepare clinician questions. It cannot diagnose, estimate personal risk, prescribe, or replace emergency services. Voice recognition may use the browser's speech service; use fictional or de-identified data only.
=======
# VitalsAI
hackathon project
>>>>>>> 0a3c71e0befb5b3d7f351ad4eecc01eae00e87b0
