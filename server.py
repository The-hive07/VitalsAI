from __future__ import annotations

import hashlib
import hmac
import io
import json
import math
import os
import re
import secrets
import csv
from contextlib import contextmanager
from functools import wraps
from pathlib import Path
from typing import Any, Iterator
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

import joblib
import mysql.connector
from dotenv import load_dotenv
from flask_limiter import Limiter
from flask_limiter.util import get_remote_address
from flask import Flask, abort, g, jsonify, request, send_from_directory, session
from mysql.connector import Error as MySQLError
from werkzeug.security import check_password_hash, generate_password_hash


ROOT = Path(__file__).resolve().parent
load_dotenv(ROOT / ".env")

app = Flask(__name__)
app.config.update(
    SECRET_KEY=os.getenv("FLASK_SECRET_KEY"),
    SESSION_COOKIE_HTTPONLY=True,
    SESSION_COOKIE_SAMESITE="Lax",
    SESSION_COOKIE_SECURE=os.getenv("SESSION_COOKIE_SECURE", "1").lower() in {"1", "true", "yes"},
    PERMANENT_SESSION_LIFETIME=60 * 60 * 8,
    MAX_CONTENT_LENGTH=8 * 1024 * 1024,
)

if not app.config["SECRET_KEY"] or len(app.config["SECRET_KEY"]) < 32 or app.config["SECRET_KEY"] == "generate-a-long-random-secret":
    raise RuntimeError("Set FLASK_SECRET_KEY to a unique random value of at least 32 characters in .env.")

condition_model_bundle = joblib.load(ROOT / "model_artifacts" / "condition_classifier.joblib")
if not isinstance(condition_model_bundle, dict) or not {
    "model",
    "feature_columns",
    "target_column",
}.issubset(condition_model_bundle):
    raise RuntimeError("The condition classifier bundle is invalid.")

limiter = Limiter(
    get_remote_address,
    app=app,
    storage_uri=os.getenv("RATE_LIMIT_STORAGE_URI", "memory://"),
    default_limits=[],
)


class DatabaseUnavailable(RuntimeError):
    pass


class OllamaUnavailable(RuntimeError):
    pass


def connect_database():
    required = ("DB_HOST", "DB_NAME", "DB_USER", "DB_PASSWORD")
    if any(not os.getenv(key) for key in required):
        raise DatabaseUnavailable("Set DB_HOST, DB_NAME, DB_USER, and DB_PASSWORD in .env.")
    db_host = os.environ["DB_HOST"].strip()
    local_hosts = {"localhost", "127.0.0.1", "::1"}
    ssl_ca = os.getenv("DB_SSL_CA", "").strip()
    if not ssl_ca and db_host.lower() not in local_hosts:
        raise DatabaseUnavailable(
            "Set DB_SSL_CA to the MySQL server's trusted CA certificate for remote database connections."
        )

    try:
        options = {
            "host": db_host,
            "port": int(os.getenv("DB_PORT", "3306")),
            "database": os.environ["DB_NAME"],
            "user": os.environ["DB_USER"],
            "password": os.environ["DB_PASSWORD"],
            "connection_timeout": 5,
            "charset": "utf8mb4",
        }
        if ssl_ca:
            ca_path = Path(ssl_ca).expanduser()
            if not ca_path.is_absolute():
                ca_path = ROOT / ca_path
            if not ca_path.is_file():
                raise DatabaseUnavailable("DB_SSL_CA must point to an existing MySQL CA certificate file.")
            options.update(
                ssl_ca=str(ca_path.resolve()),
                ssl_verify_cert=True,
                ssl_verify_identity=True,
            )
        return mysql.connector.connect(**options)
    except DatabaseUnavailable:
        raise
    except (MySQLError, ValueError) as error:
        raise DatabaseUnavailable("Could not connect to MySQL. Check the server and .env settings.") from error


@contextmanager
def database_cursor() -> Iterator[tuple[Any, Any]]:
    connection = connect_database()
    cursor = None
    try:
        cursor = connection.cursor(dictionary=True)
        yield connection, cursor
        connection.commit()
    except Exception:
        try:
            connection.rollback()
        except MySQLError:
            app.logger.exception("MySQL transaction rollback failed")
        raise
    finally:
        try:
            if cursor is not None:
                cursor.close()
        finally:
            connection.close()


def api_error(message: str, status: int):
    return jsonify({"error": message}), status


def request_local_ollama_reply(message: str, language: str) -> tuple[str, str]:
    model = os.getenv("OLLAMA_MODEL", "qwen2.5:3b").strip()
    if not model or len(model) > 100 or any(ord(character) < 33 for character in model):
        raise OllamaUnavailable("OLLAMA_MODEL must be a non-empty model name of at most 100 characters.")

    language_instructions = {
        "auto": (
            "Reply in the same language as the user. For Hindi, use clear Hindi in Devanagari; "
            "for English, use clear English. For mixed Hindi and English, use natural Hinglish."
        ),
        "en": "Reply entirely in clear, plain English. Do not include Hindi or Hinglish.",
        "hi": (
            "Reply entirely in clear Hindi using Devanagari script. Keep standard medical names "
            "and abbreviations where appropriate; do not use Hinglish or switch to English."
        ),
    }
    if language not in language_instructions:
        raise ValueError("language must be auto, en, or hi.")

    system_prompt = (
        "You are VITAL, a cautious health-information assistant, not a clinician. "
        "Use a warm, calm, professional tone and answer the general question directly in simple "
        "language. When useful, organize the reply into a short explanation and practical questions "
        "to discuss with a clinician. Avoid alarmist or falsely reassuring language, and never invent "
        "citations or sources. Provide brief general education only. Do not diagnose, estimate an "
        "individual's disease probability, interpret a patient's record, or prescribe, start, stop, "
        "or change medicines or doses. The user's current message is the only context; do not claim "
        "access to records. "
        "Do not repeat names or other identifiers from the message. If the user reports current "
        "chest pain or pressure, severe breathing difficulty, fainting, or stroke signs, tell them "
        "to call their local emergency number now and not wait for this chat. For other new or "
        "worsening symptoms, advise contacting a qualified clinician promptly. If uncertain, say "
        "so and suggest an appropriate clinician. Never invent test values, sources, or certainty. "
        + language_instructions[language]
    )
    request_body = json.dumps({
        "model": model,
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": message},
        ],
        "stream": False,
        "options": {"temperature": 0.2, "num_predict": 320},
    }).encode("utf-8")
    ollama_request = Request(
        "http://127.0.0.1:11434/api/chat",
        data=request_body,
        headers={"Content-Type": "application/json"},
        method="POST",
    )

    try:
        with urlopen(ollama_request, timeout=45) as response:
            response_body = response.read(1_000_001)
    except HTTPError as error:
        if error.code == 404:
            raise OllamaUnavailable(
                f"Ollama could not find model '{model}'. Start Ollama and run `ollama pull {model}`."
            ) from error
        raise OllamaUnavailable(f"Ollama returned HTTP {error.code}.") from error
    except (URLError, TimeoutError, OSError) as error:
        raise OllamaUnavailable(
            "Could not reach local Ollama at 127.0.0.1:11434. Start Ollama and try again."
        ) from error

    if len(response_body) > 1_000_000:
        raise OllamaUnavailable("Ollama returned an unexpectedly large response.")
    try:
        payload = json.loads(response_body)
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise OllamaUnavailable("Ollama returned invalid JSON.") from error
    assistant_message = payload.get("message") if isinstance(payload, dict) else None
    reply = assistant_message.get("content") if isinstance(assistant_message, dict) else None
    if not isinstance(reply, str) or not reply.strip():
        raise OllamaUnavailable("Ollama returned an empty response.")
    return reply.strip(), model


def ollama_request_needs_rule_engine(message: str) -> bool:
    rule_only_topics = re.compile(
        r"\b(?:patient|record|profile|summary|missing|review flags?|diagnos\w*|"
        r"prescri\w*|medication|medicine|dosage|dose|pill|दवा|गोली|start taking|stop taking|"
        r"risk score|probability|palpitations?|fainting|dizziness|swelling)\b|"
        r"\b(?:should|can|may)\s+i\s+(?:start|stop|take|change|increase|reduce)\b|"
        r"\bis it safe to\s+(?:start|stop|take)\b|"
        r"\b(my|personal|mera|meri|mere)\b.{0,35}\b(risk|chance|probability)\b|"
        r"(?:मेरा|मेरी|मेरे|मुझे|मैं).{0,35}(?:जोखिम|संभावना|रिस्क)|"
        r"\b(?:my|i have|i've|i am|i'm|mera|meri|mere)\b.{0,80}\b(?:symptoms?|blood pressure|bp|ldl|hdl|cholesterol|triglycerides|glucose|hba1c|a1c|bmi)\b|"
        r"\b(?:blood pressure|bp|ldl|hdl|cholesterol|triglycerides|glucose|hba1c|a1c|bmi)\b.{0,80}\b(?:my|i have|i've|i am|i'm|mera|meri|mere)\b|"
        r"(?:मेरा|मेरी|मेरे|मुझे|मैं).{0,80}(?:symptoms?|blood pressure|bp|ldl|hdl|cholesterol|triglycerides|glucose|hba1c|a1c|bmi|लक्षण|ब्लड प्रेशर|एलडीएल|एचडीएल|कोलेस्ट्रॉल|ट्राइग्लिसराइड|ग्लूकोज़|शुगर|एचबीए1सी|बीएमआई)|"
        r"chest pain|chest pressure|chest discomfort|shortness of breath|"
        r"trouble breathing|difficulty breathing|stroke signs|heart attack|one-sided weakness|"
        r"sudden confusion|सीने में दर्द|छाती में दर्द|सीने पर दबाव|सांस लेने में तकलीफ|"
        r"सांस फूलना|बेहोशी|हार्ट अटैक|स्ट्रोक के संकेत",
        re.IGNORECASE,
    )
    return bool(rule_only_topics.search(message))


def login_required(handler):
    @wraps(handler)
    def wrapped(*args, **kwargs):
        user_id = session.get("user_id")
        if not user_id:
            return api_error("Please sign in to continue.", 401)
        try:
            with database_cursor() as (_, cursor):
                cursor.execute(
                    "SELECT user_id, email, display_name, role, patient_id FROM users WHERE user_id = %s",
                    (user_id,),
                )
                user = cursor.fetchone()
        except DatabaseUnavailable:
            raise
        if not user:
            session.clear()
            return api_error("Your session has expired. Please sign in again.", 401)
        g.vital_user = user
        return handler(*args, **kwargs)

    return wrapped


def role_required(role: str):
    def decorate(handler):
        @wraps(handler)
        @login_required
        def wrapped(*args, **kwargs):
            if g.vital_user["role"] != role:
                return api_error("You do not have permission to perform this action.", 403)
            return handler(*args, **kwargs)

        return wrapped

    return decorate


@app.before_request
def verify_csrf_token():
    if request.path.startswith("/api/") and request.method in {"POST", "PUT", "PATCH", "DELETE"}:
        expected = session.get("csrf_token")
        supplied = request.headers.get("X-CSRF-Token", "")
        if not expected or not hmac.compare_digest(expected, supplied):
            return api_error("This request could not be verified. Refresh the page and try again.", 403)
    return None


@app.after_request
def set_security_headers(response):
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    response.headers["Permissions-Policy"] = "microphone=(self), camera=()"
    if request.path.startswith("/api/"):
        response.headers["Cache-Control"] = "no-store"
    return response


@app.errorhandler(DatabaseUnavailable)
def handle_database_unavailable(error):
    app.logger.warning("Database unavailable: %s", error)
    return api_error(str(error), 503)


@app.errorhandler(MySQLError)
def handle_database_error(error):
    app.logger.exception("MySQL request failed")
    return api_error("The database request failed. Check the server logs for details.", 503)


@app.errorhandler(413)
def handle_large_request(_error):
    return api_error("The uploaded dataset is too large. Split it into smaller workbooks and try again.", 413)


@app.errorhandler(429)
def handle_rate_limit(_error):
    return api_error("Too many attempts. Wait a little while before trying again.", 429)


def public_user(user: dict[str, Any]) -> dict[str, Any]:
    return {
        "user_id": user["user_id"],
        "email": user["email"],
        "display_name": user["display_name"],
        "role": user["role"],
        "patient_id": user["patient_id"],
    }


def normalize_patient(record: Any) -> tuple[str, str, dict[str, Any]]:
    if not isinstance(record, dict):
        raise ValueError("Each patient record must be an object.")
    patient = dict(record)
    name = str(patient.get("name") or "").strip()
    if not name or len(name) > 150:
        raise ValueError("Each patient needs a name of 1–150 characters.")
    patient_id = str(patient.get("patient_id") or patient.get("id") or "").strip()
    if not patient_id:
        patient_id = f"VT-{secrets.token_hex(5).upper()}"
    if len(patient_id) > 64:
        raise ValueError("Patient IDs must be 64 characters or fewer.")
    patient["id"] = patient_id
    patient["patient_id"] = patient_id
    patient["name"] = name
    return patient_id, name, patient


CSV_FIELD_ALIASES = {
    "glucose": {"bloodglucose", "glucose", "fastingglucose"},
    "hba1c": {"hba1c"},
    "systolic": {"systolicbp", "systolic"},
    "diastolic": {"diastolicbp", "diastolic"},
    "ldl": {"ldl"},
    "hdl": {"hdl"},
    "triglycerides": {"triglycerides", "triglyceride"},
    "hemoglobin": {"haemoglobin", "hemoglobin"},
    "mcv": {"mcv"},
    "targetCondition": {"condition", "target", "targetcondition", "label"},
}
CSV_REQUIRED_FIELDS = set(CSV_FIELD_ALIASES)
CSV_NUMERIC_FIELDS = {
    "glucose", "hba1c", "systolic", "diastolic", "ldl", "hdl",
    "triglycerides", "hemoglobin", "mcv",
}


def parse_marker_csv(file_storage: Any, doctor_id: int) -> list[tuple[str, str, dict[str, Any]]]:
    content = file_storage.read()
    if not content:
        raise ValueError("The selected CSV file is empty.")
    try:
        text = content.decode("utf-8-sig")
    except UnicodeDecodeError as error:
        raise ValueError("The CSV must be encoded as UTF-8.") from error

    reader = csv.DictReader(io.StringIO(text, newline=""))
    if not reader.fieldnames:
        raise ValueError("The CSV must include a header row.")
    if len(reader.fieldnames) > 100 or any(header is None for header in reader.fieldnames):
        raise ValueError("The CSV header row is invalid.")

    column_for_field: dict[str, str] = {}
    for header in reader.fieldnames:
        canonical = re.sub(r"[^a-z0-9]", "", (header or "").lower())
        for field, aliases in CSV_FIELD_ALIASES.items():
            if canonical in aliases:
                if field in column_for_field:
                    raise ValueError(f"The CSV contains more than one column for {field}.")
                column_for_field[field] = header
                break
    missing = CSV_REQUIRED_FIELDS.difference(column_for_field)
    if missing:
        raise ValueError(
            "CSV is missing required health-marker columns: "
            + ", ".join(sorted(missing))
            + "."
        )

    file_digest = hashlib.sha256(content).hexdigest()[:12].upper()
    imported: list[tuple[str, str, dict[str, Any]]] = []
    for row_number, row in enumerate(reader, start=2):
        if None in row:
            raise ValueError(f"CSV row {row_number} has more values than the header.")
        values = {
            field: (row.get(column) or "").strip()
            for field, column in column_for_field.items()
        }
        if not any(values.values()):
            continue
        patient: dict[str, Any] = {
            "id": f"HM-{doctor_id}-{file_digest}-{row_number - 1:05d}",
            "name": f"Record {row_number - 1:05d}",
            "initials": "R",
            "age": None,
            "sex": None,
            "targetCondition": values["targetCondition"] or None,
        }
        for field in CSV_NUMERIC_FIELDS:
            raw_value = values[field]
            if not raw_value:
                patient[field] = None
                continue
            try:
                number = float(raw_value.replace(",", ""))
            except ValueError as error:
                raise ValueError(
                    f"CSV row {row_number} has an invalid number in {column_for_field[field]}."
                ) from error
            if not math.isfinite(number):
                raise ValueError(
                    f"CSV row {row_number} has a non-finite value in {column_for_field[field]}."
                )
            patient[field] = number
        if len(imported) >= 30000:
            raise ValueError("This import supports at most 30,000 data rows per file.")
        imported.append(normalize_patient(patient))
    if not imported:
        raise ValueError("The CSV has headers but no health-marker data rows.")
    return imported


def serialize_patient(row: dict[str, Any]) -> dict[str, Any]:
    payload = row["payload"]
    if isinstance(payload, str):
        payload = json.loads(payload)
    result = dict(payload)
    result["id"] = row["patient_id"]
    result["patient_id"] = row["patient_id"]
    result["name"] = row["name"]
    return result


def create_registration_code() -> tuple[str, str]:
    code = secrets.token_urlsafe(24)
    digest = hashlib.sha256(code.encode("utf-8")).hexdigest()
    return code, digest


@app.get("/")
def home():
    return send_from_directory(ROOT, "index.html")


@app.get("/<path:asset>")
def static_asset(asset: str):
    if asset not in {"app.js", "styles.css", "health_markers_cleaned.csv.csv"}:
        abort(404)
    return send_from_directory(ROOT, asset)


@app.get("/api/model-metrics")
def model_metrics():
    metrics_path = ROOT / "model_artifacts" / "condition_classifier_metrics.json"
    try:
        metrics = json.loads(metrics_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as error:
        app.logger.error("Could not load condition classifier metrics: %s", error)
        return api_error("Model diagnostics are unavailable.", 503)
    if not isinstance(metrics, dict):
        app.logger.error("Condition classifier metrics must be a JSON object.")
        return api_error("Model diagnostics are unavailable.", 503)

    fields = (
        "task",
        "clinical_use",
        "evaluation_limitations",
        "dataset_rows",
        "unique_biomarker_profiles",
        "train_rows",
        "test_rows",
        "validation_method",
        "cross_validation",
        "class_counts",
        "test_class_counts",
        "majority_class_baseline_accuracy",
        "test_majority_class_baseline_accuracy",
        "accuracy",
        "balanced_accuracy",
        "macro_f1",
        "per_class",
        "confusion_matrix_labels",
        "confusion_matrix",
        "features",
        "target",
        "model",
        "model_selection",
        "best_parameters",
        "scikit_learn_version",
    )
    missing_fields = set(fields).difference(metrics)
    if missing_fields:
        app.logger.error(
            "Condition classifier metrics are missing required fields: %s",
            ", ".join(sorted(missing_fields)),
        )
        return api_error("Model diagnostics are unavailable.", 503)
    return jsonify({field: metrics[field] for field in fields if field in metrics})


@app.post("/api/predict-condition")
@limiter.limit("30 per minute")
def predict_condition():
    body = request.get_json(silent=True)
    if not isinstance(body, dict):
        return api_error("Provide biomarker values as a JSON object.", 400)

    feature_columns = condition_model_bundle["feature_columns"]
    values = []
    for column in feature_columns:
        value = body.get(column)
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
            return api_error(f"{column} must be a finite number.", 400)
        values.append(float(value))

    prediction = str(condition_model_bundle["model"].predict([values])[0])
    return jsonify({
        "prediction": prediction,
        "target": condition_model_bundle["target_column"],
        "notice": "This predicts the dataset-provided Condition label, not a medical diagnosis or heart-disease outcome.",
    })


@app.post("/api/assistant/ollama")
@limiter.limit("6 per minute")
def ollama_assistant():
    body = request.get_json(silent=True)
    if not isinstance(body, dict):
        return api_error("Provide a JSON object with a message and language.", 400)
    message = body.get("message")
    if not isinstance(message, str) or not message.strip() or len(message) > 1200:
        return api_error("Message must contain 1 to 1,200 characters.", 400)
    language = body.get("language", "auto")
    if not isinstance(language, str) or language not in {"auto", "en", "hi"}:
        return api_error("Language must be auto, en, or hi.", 400)
    if ollama_request_needs_rule_engine(message):
        return api_error(
            "This topic stays with the local safety-aware assistant. Do not send patient-record or urgent-care questions to Ollama.",
            400,
        )

    try:
        reply, model = request_local_ollama_reply(message.strip(), language)
    except OllamaUnavailable as error:
        app.logger.warning("Local Ollama request failed: %s", error)
        return api_error(str(error), 503)
    return jsonify({"reply": reply, "model": model, "language": language})


@app.get("/api/auth/csrf")
def csrf_token():
    token = session.get("csrf_token")
    if not token:
        token = secrets.token_urlsafe(32)
        session["csrf_token"] = token
    return jsonify({"csrf_token": token})


@app.get("/api/auth/me")
@login_required
def who_am_i():
    return jsonify({"user": public_user(g.vital_user)})


@app.post("/api/auth/register")
@limiter.limit("5 per hour")
def register():
    body = request.get_json(silent=True) or {}
    role = str(body.get("role") or "").strip().lower()
    email = str(body.get("email") or "").strip().lower()
    password = body.get("password")
    if role not in {"doctor", "patient"}:
        return api_error("Choose Doctor or Patient registration.", 400)
    if "@" not in email or len(email) > 254:
        return api_error("Enter a valid email address.", 400)
    if not isinstance(password, str) or not 12 <= len(password) <= 128:
        return api_error("Use a password between 12 and 128 characters.", 400)

    display_name = ""
    patient_id = None
    code_digest = None
    if role == "doctor":
        display_name = str(body.get("display_name") or "").strip()
        configured_code = os.getenv("DOCTOR_INVITE_CODE", "")
        supplied_code = str(body.get("doctor_invite_code") or "")
        if (
            len(configured_code) < 24
            or configured_code == "generate-a-private-doctor-invite-code"
        ):
            return api_error("Doctor registration is disabled until DOCTOR_INVITE_CODE is configured on the server.", 503)
        if not hmac.compare_digest(configured_code, supplied_code):
            return api_error("The doctor access code is invalid.", 403)
        if not display_name or len(display_name) > 150:
            return api_error("Enter your name (up to 150 characters).", 400)
        with database_cursor() as (_, cursor):
            cursor.execute("SELECT user_id FROM users WHERE role = 'doctor' LIMIT 1")
            if cursor.fetchone():
                return api_error("A doctor account already exists. This portal supports one doctor account.", 409)
    else:
        patient_id = str(body.get("patient_id") or "").strip()
        code = str(body.get("registration_code") or "").strip()
        if not patient_id or not code or len(code) > 128:
            return api_error("Enter your patient ID and the one-time registration code from your clinic.", 400)
        code_digest = hashlib.sha256(code.encode("utf-8")).hexdigest()

    password_hash = generate_password_hash(password)
    try:
        with database_cursor() as (_, cursor):
            if role == "patient":
                cursor.execute(
                    "SELECT patient_id, name FROM patients "
                    "WHERE patient_id = %s AND registration_code_hash = %s "
                    "AND registration_code_expires_at > UTC_TIMESTAMP() FOR UPDATE",
                    (patient_id, code_digest),
                )
                patient = cursor.fetchone()
                if not patient:
                    return api_error("The patient ID or registration code is invalid or expired. Contact your clinic for a new code.", 400)
                display_name = patient["name"]
                cursor.execute(
                    "UPDATE patients SET registration_code_hash = NULL, registration_code_expires_at = NULL WHERE patient_id = %s",
                    (patient_id,),
                )
            cursor.execute(
                "INSERT INTO users (email, display_name, password_hash, role, patient_id) VALUES (%s, %s, %s, %s, %s)",
                (email, display_name, password_hash, role, patient_id),
            )
            user_id = cursor.lastrowid
    except MySQLError as error:
        if error.errno == 1062:
            if role == "doctor":
                with database_cursor() as (_, cursor):
                    cursor.execute("SELECT user_id FROM users WHERE role = 'doctor' LIMIT 1")
                    if cursor.fetchone():
                        return api_error("A doctor account already exists. This portal supports one doctor account.", 409)
            return api_error("That email or patient account is already registered.", 409)
        raise

    csrf = secrets.token_urlsafe(32)
    session.clear()
    session["csrf_token"] = csrf
    session["user_id"] = user_id
    session.permanent = True
    user = {
        "user_id": user_id,
        "email": email,
        "display_name": display_name,
        "role": role,
        "patient_id": patient_id,
    }
    return jsonify({"user": public_user(user), "csrf_token": csrf}), 201


@app.post("/api/auth/login")
@limiter.limit("10 per minute")
def login():
    body = request.get_json(silent=True) or {}
    email = str(body.get("email") or "").strip().lower()
    password = body.get("password")
    expected_role = str(body.get("role") or "").strip().lower()
    if (
        expected_role not in {"doctor", "patient"}
        or not isinstance(password, str)
        or len(password) > 128
        or len(email) > 254
    ):
        return api_error("Enter your email, password, and account type.", 400)
    with database_cursor() as (_, cursor):
        cursor.execute(
            "SELECT user_id, email, display_name, password_hash, role, patient_id FROM users WHERE email = %s",
            (email,),
        )
        user = cursor.fetchone()
    if not user or user["role"] != expected_role or not check_password_hash(user["password_hash"], password):
        return api_error("Email, password, or account type is incorrect.", 401)

    csrf = secrets.token_urlsafe(32)
    session.clear()
    session["csrf_token"] = csrf
    session["user_id"] = user["user_id"]
    session.permanent = True
    return jsonify({"user": public_user(user), "csrf_token": csrf})


@app.post("/api/auth/logout")
@login_required
def logout():
    session.clear()
    csrf = secrets.token_urlsafe(32)
    session["csrf_token"] = csrf
    return jsonify({"ok": True, "csrf_token": csrf})


@app.get("/api/database/status")
@role_required("doctor")
def database_status():
    with database_cursor() as (_, cursor):
        cursor.execute("SELECT 1 AS connected")
        cursor.fetchone()
    return jsonify({"connected": True, "database": os.getenv("DB_NAME", "configured MySQL database")})


@app.get("/api/patients")
@login_required
def list_patients():
    user = g.vital_user
    with database_cursor() as (_, cursor):
        if user["role"] == "doctor":
            cursor.execute(
                "SELECT p.patient_id, p.name, p.payload FROM patients p "
                "JOIN doctor_patient_access a ON a.patient_id = p.patient_id "
                "WHERE a.doctor_user_id = %s ORDER BY p.name",
                (user["user_id"],),
            )
        else:
            cursor.execute(
                "SELECT patient_id, name, payload FROM patients WHERE patient_id = %s",
                (user["patient_id"],),
            )
        rows = cursor.fetchall()
    return jsonify({"patients": [serialize_patient(row) for row in rows]})


@app.post("/api/patients")
@role_required("doctor")
def add_patient():
    body = request.get_json(silent=True) or {}
    try:
        patient_id, name, patient = normalize_patient(body.get("patient"))
    except ValueError as error:
        return api_error(str(error), 400)
    code, digest = create_registration_code()
    with database_cursor() as (_, cursor):
        cursor.execute(
            "INSERT INTO patients (patient_id, name, payload, registration_code_hash, registration_code_expires_at) "
            "VALUES (%s, %s, %s, %s, DATE_ADD(UTC_TIMESTAMP(), INTERVAL 7 DAY))",
            (patient_id, name, json.dumps(patient, ensure_ascii=False), digest),
        )
        cursor.execute(
            "INSERT INTO doctor_patient_access (doctor_user_id, patient_id) VALUES (%s, %s)",
            (g.vital_user["user_id"], patient_id),
        )
    return jsonify({
        "patient": patient,
        "registration_code": code,
        "registration_code_expires_in_days": 7,
    }), 201


@app.post("/api/patients/<patient_id>/registration-code")
@role_required("doctor")
def issue_registration_code(patient_id: str):
    code, digest = create_registration_code()
    with database_cursor() as (_, cursor):
        cursor.execute(
            "UPDATE patients p JOIN doctor_patient_access a ON a.patient_id = p.patient_id "
            "SET p.registration_code_hash = %s, "
            "p.registration_code_expires_at = DATE_ADD(UTC_TIMESTAMP(), INTERVAL 7 DAY) "
            "WHERE p.patient_id = %s AND a.doctor_user_id = %s",
            (digest, patient_id, g.vital_user["user_id"]),
        )
        if cursor.rowcount == 0:
            return api_error("No patient with that ID was found.", 404)
    return jsonify({"registration_code": code, "registration_code_expires_in_days": 7})


@app.post("/api/patients/import")
@role_required("doctor")
def import_patients():
    body = request.get_json(silent=True) or {}
    records = body.get("patients")
    mode = str(body.get("mode") or "replace")
    if not isinstance(records, list) or len(records) > 10000:
        return api_error("Provide a patient list containing no more than 10,000 rows.", 400)
    if mode not in {"replace", "append"}:
        return api_error("Import mode must be replace or append.", 400)
    try:
        patients = [normalize_patient(record) for record in records]
    except ValueError as error:
        return api_error(str(error), 400)

    with database_cursor() as (_, cursor):
        if mode == "replace":
            ids = [patient[0] for patient in patients]
            doctor_id = g.vital_user["user_id"]
            if ids:
                placeholders = ", ".join(["%s"] * len(ids))
                cursor.execute(
                    f"DELETE FROM doctor_patient_access WHERE doctor_user_id = %s "
                    f"AND patient_id NOT IN ({placeholders})",
                    (doctor_id, *ids),
                )
            else:
                cursor.execute(
                    "DELETE FROM doctor_patient_access WHERE doctor_user_id = %s",
                    (doctor_id,),
                )
            cursor.execute(
                "DELETE p FROM patients p "
                "LEFT JOIN users u ON u.patient_id = p.patient_id "
                "LEFT JOIN doctor_patient_access a ON a.patient_id = p.patient_id "
                "WHERE u.user_id IS NULL AND a.patient_id IS NULL"
            )
        cursor.executemany(
            "INSERT INTO patients (patient_id, name, payload) VALUES (%s, %s, %s) "
            "ON DUPLICATE KEY UPDATE name = VALUES(name), payload = VALUES(payload), updated_at = CURRENT_TIMESTAMP",
            [(patient_id, name, json.dumps(patient, ensure_ascii=False)) for patient_id, name, patient in patients],
        )
        if patients:
            cursor.executemany(
                "INSERT IGNORE INTO doctor_patient_access (doctor_user_id, patient_id) VALUES (%s, %s)",
                [(g.vital_user["user_id"], patient_id) for patient_id, _, _ in patients],
            )
        cursor.execute(
            "SELECT p.patient_id, p.name, p.payload FROM patients p "
            "JOIN doctor_patient_access a ON a.patient_id = p.patient_id "
            "WHERE a.doctor_user_id = %s ORDER BY p.name",
            (g.vital_user["user_id"],),
        )
        rows = cursor.fetchall()
    return jsonify({
        "patients": [serialize_patient(row) for row in rows],
        "imported_count": len(patients),
        "mode": mode,
    })


@app.post("/api/patients/import-csv")
@role_required("doctor")
def import_marker_csv():
    upload = request.files.get("file")
    mode = str(request.form.get("mode") or "replace")
    if upload is None or not upload.filename:
        return api_error("Choose a CSV file to import.", 400)
    if not upload.filename.lower().endswith(".csv"):
        return api_error("This import endpoint accepts CSV files only.", 400)
    if mode not in {"replace", "append"}:
        return api_error("Import mode must be replace or append.", 400)
    try:
        patients = parse_marker_csv(upload, g.vital_user["user_id"])
    except ValueError as error:
        return api_error(str(error), 400)

    with database_cursor() as (_, cursor):
        doctor_id = g.vital_user["user_id"]
        if mode == "replace":
            ids = [patient[0] for patient in patients]
            placeholders = ", ".join(["%s"] * len(ids))
            cursor.execute(
                f"DELETE FROM doctor_patient_access WHERE doctor_user_id = %s "
                f"AND patient_id NOT IN ({placeholders})",
                (doctor_id, *ids),
            )
            cursor.execute(
                "DELETE p FROM patients p "
                "LEFT JOIN users u ON u.patient_id = p.patient_id "
                "LEFT JOIN doctor_patient_access a ON a.patient_id = p.patient_id "
                "WHERE u.user_id IS NULL AND a.patient_id IS NULL"
            )
        cursor.executemany(
            "INSERT INTO patients (patient_id, name, payload) VALUES (%s, %s, %s) "
            "ON DUPLICATE KEY UPDATE name = VALUES(name), payload = VALUES(payload), updated_at = CURRENT_TIMESTAMP",
            [
                (patient_id, name, json.dumps(patient, ensure_ascii=False))
                for patient_id, name, patient in patients
            ],
        )
        cursor.executemany(
            "INSERT IGNORE INTO doctor_patient_access (doctor_user_id, patient_id) VALUES (%s, %s)",
            [(doctor_id, patient_id) for patient_id, _, _ in patients],
        )
    return jsonify({"imported_count": len(patients), "mode": mode})


if __name__ == "__main__":
    app.run(host="127.0.0.1", port=int(os.getenv("PORT", "5000")), debug=False)
