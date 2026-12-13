let patients = [];
let activeFilter = "all";
let searchTerm = "";
let selectedPatient = null;
let datasetSource = "Public preview";
let isSavingPatient = false;
let currentUser = null;
let currentRole = "public";
let legacyPatientRecords = null;
let csrfToken = "";
let speechRecognition = null;
let voiceListening = false;
let voiceTranscriptCaptured = false;
let voiceErrorMessage = "";
let spokenRepliesEnabled = false;
let speechRequestId = 0;
let preferredHindiVoice = null;
let preferredEnglishVoice = null;
let currentPage = 1;
let directoryPage = 1;
let conditionPredictionRequestId = 0;
let manualRiskProfile = null;
let pendingDemoScenario = null;
let modelDiagnosticsLoaded = false;
let modelDiagnosticsLoading = false;
const pageSize = 6;
const directoryPageSize = 100;

async function apiRequest(url, options = {}) {
  const method = (options.method || "GET").toUpperCase();
  const headers = new Headers(options.headers || {});
  if (options.body && !(options.body instanceof FormData) && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  if (["POST", "PUT", "PATCH", "DELETE"].includes(method) && csrfToken) {
    headers.set("X-CSRF-Token", csrfToken);
  }
  const response = await fetch(url, { ...options, method, headers, credentials: "same-origin" });
  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new Error("The server returned an unreadable response. Check that the VITAL backend is running.");
  }
  if (!response.ok) {
    const error = new Error(payload.error || `The request failed (${response.status}).`);
    error.status = response.status;
    throw error;
  }
  return payload;
}

async function ensureCsrfToken() {
  if (csrfToken) return;
  const response = await fetch("/api/auth/csrf", { credentials: "same-origin" });
  if (!response.ok) throw new Error(`Could not initialize a secure request (${response.status}).`);
  const payload = await response.json();
  if (typeof payload.csrf_token !== "string" || !payload.csrf_token) {
    throw new Error("The server did not provide a CSRF token.");
  }
  csrfToken = payload.csrf_token;
}

function normalizeLoadedPatient(patient) {
  const names = String(patient.name || "").trim().split(/\s+/).filter(Boolean);
  return {
    ...patient,
    id: String(patient.patient_id || patient.id || ""),
    initials: patient.initials || `${names[0]?.[0] || "P"}${names[1]?.[0] || ""}`.toUpperCase()
  };
}

function prepareLegacyMigration() {
  const panel = document.getElementById("legacyMigrationPanel");
  const button = document.getElementById("migrateLegacyBtn");
  panel.hidden = true;
  button.hidden = true;
  legacyPatientRecords = null;
  if (currentRole !== "doctor") return;
  try {
    const savedRecords = localStorage.getItem("vital-ai-patients");
    if (!savedRecords) return;
    panel.hidden = false;
    const parsedRecords = JSON.parse(savedRecords);
    if (!Array.isArray(parsedRecords) || !parsedRecords.every((record) => record && typeof record.name === "string")) {
      document.getElementById("legacyMigrationStatus").textContent =
        "Legacy browser data was found but does not match the expected patient-record format. It was not changed; use Excel import instead.";
      return;
    }
    if (!parsedRecords.length) {
      document.getElementById("legacyMigrationStatus").textContent = "Legacy browser storage contains no patient records.";
      return;
    }
    legacyPatientRecords = parsedRecords;
    button.hidden = false;
    document.getElementById("legacyMigrationStatus").textContent =
      `Found ${parsedRecords.length} records saved by the previous version of this browser. Import them into MySQL to continue using them.`;
  } catch (error) {
    panel.hidden = false;
    document.getElementById("legacyMigrationStatus").textContent =
      `Could not read legacy browser records: ${error.message}. The stored data was not changed.`;
  }
}

function showPublicDashboard() {
  currentUser = null;
  currentRole = "public";
  patients = [];
  datasetSource = "Public preview";
  document.getElementById("sidebarUserName").textContent = "Dr The-Hive";
  document.getElementById("sidebarUserRole").textContent = "Doctor";
  document.getElementById("sidebarAvatar").textContent = "D";
  document.getElementById("pageTitle").textContent = "Heart Health Overview";
  document.querySelectorAll(".doctor-only").forEach((element) => {
    element.hidden = true;
  });
  document.querySelectorAll(".app-page").forEach((section) => {
    section.hidden = section.id !== "overviewPage";
  });
  document.getElementById("appShell").hidden = false;
  renderPatients();
  loadPublicCsvDataset();
}

function parseCsvRows(text) {
  const rows = [];
  let row = [];
  let value = "";
  let quoted = false;
  const input = String(text || "").replace(/^\uFEFF/, "");

  for (let index = 0; index < input.length; index += 1) {
    const char = input[index];
    if (char === '"') {
      if (quoted && input[index + 1] === '"') {
        value += '"';
        index += 1;
      } else {
        quoted = !quoted;
      }
    } else if (char === "," && !quoted) {
      row.push(value);
      value = "";
    } else if ((char === "\n" || char === "\r") && !quoted) {
      if (char === "\r" && input[index + 1] === "\n") index += 1;
      row.push(value);
      if (row.some((cell) => cell.trim() !== "")) rows.push(row);
      row = [];
      value = "";
    } else {
      value += char;
    }
  }

  row.push(value);
  if (row.some((cell) => cell.trim() !== "")) rows.push(row);
  return rows;
}

async function loadPublicCsvDataset() {
  try {
    const response = await fetch("./health_markers_cleaned.csv.csv", { cache: "no-store" });
    if (!response.ok) throw new Error(`Could not load the CSV dataset (${response.status}).`);
    const rows = parseCsvRows(await response.text());
    patients = mapPatientRows(rows).map(normalizeLoadedPatient);
    patients = patients.map((patient, index) => {
      const id = `HM-${String(index + 1).padStart(5, "0")}`;
      return {
        ...patient,
        id,
        name: `Patient ${String(index + 1).padStart(5, "0")}`,
        initials: "P"
      };
    });
    datasetSource = "health_markers_cleaned.csv";
    currentPage = 1;
    directoryPage = 1;
    renderPatients();
    if (manualRiskProfile) renderRiskDashboard(manualRiskProfile);
  } catch (error) {
    showToast(`Could not load the CSV dataset: ${error.message}`);
  }
}

const regionOptionsByCountry = {
  "Australia": "Australian Capital Territory, New South Wales, Northern Territory, Queensland, South Australia, Tasmania, Victoria, Western Australia".split(", "),
  "Brazil": "Acre, Alagoas, Amapá, Amazonas, Bahia, Ceará, Distrito Federal, Espírito Santo, Goiás, Maranhão, Mato Grosso, Mato Grosso do Sul, Minas Gerais, Pará, Paraíba, Paraná, Pernambuco, Piauí, Rio de Janeiro, Rio Grande do Norte, Rio Grande do Sul, Rondônia, Roraima, Santa Catarina, São Paulo, Sergipe, Tocantins".split(", "),
  "Canada": "Alberta, British Columbia, Manitoba, New Brunswick, Newfoundland and Labrador, Northwest Territories, Nova Scotia, Nunavut, Ontario, Prince Edward Island, Quebec, Saskatchewan, Yukon".split(", "),
  "Germany": "Baden-Württemberg, Bavaria, Berlin, Brandenburg, Bremen, Hamburg, Hesse, Lower Saxony, Mecklenburg-Vorpommern, North Rhine-Westphalia, Rhineland-Palatinate, Saarland, Saxony, Saxony-Anhalt, Schleswig-Holstein, Thuringia".split(", "),
  "India": "Andaman and Nicobar Islands, Andhra Pradesh, Arunachal Pradesh, Assam, Bihar, Chandigarh, Chhattisgarh, Dadra and Nagar Haveli and Daman and Diu, Delhi, Goa, Gujarat, Haryana, Himachal Pradesh, Jammu and Kashmir, Jharkhand, Karnataka, Kerala, Ladakh, Lakshadweep, Madhya Pradesh, Maharashtra, Manipur, Meghalaya, Mizoram, Nagaland, Odisha, Puducherry, Punjab, Rajasthan, Sikkim, Tamil Nadu, Telangana, Tripura, Uttar Pradesh, Uttarakhand, West Bengal".split(", "),
  "Japan": "Aichi, Akita, Aomori, Chiba, Ehime, Fukui, Fukuoka, Fukushima, Gifu, Gunma, Hiroshima, Hokkaido, Hyogo, Ibaraki, Ishikawa, Iwate, Kagawa, Kagoshima, Kanagawa, Kochi, Kumamoto, Kyoto, Mie, Miyagi, Miyazaki, Nagano, Nagasaki, Nara, Niigata, Oita, Okayama, Okinawa, Osaka, Saga, Saitama, Shiga, Shimane, Shizuoka, Tochigi, Tokushima, Tokyo, Tottori, Toyama, Wakayama, Yamagata, Yamaguchi, Yamanashi".split(", "),
  "Mexico": "Aguascalientes, Baja California, Baja California Sur, Campeche, Chiapas, Chihuahua, Ciudad de México, Coahuila, Colima, Durango, Guanajuato, Guerrero, Hidalgo, Jalisco, México, Michoacán, Morelos, Nayarit, Nuevo León, Oaxaca, Puebla, Querétaro, Quintana Roo, San Luis Potosí, Sinaloa, Sonora, Tabasco, Tamaulipas, Tlaxcala, Veracruz, Yucatán, Zacatecas".split(", "),
  "New Zealand": "Auckland, Bay of Plenty, Canterbury, Chatham Islands, Gisborne, Hawke's Bay, Manawatū-Whanganui, Marlborough, Nelson, Northland, Otago, Southland, Taranaki, Tasman, Waikato, Wellington, West Coast".split(", "),
  "Nigeria": "Abia, Adamawa, Akwa Ibom, Anambra, Bauchi, Bayelsa, Benue, Borno, Cross River, Delta, Ebonyi, Edo, Ekiti, Enugu, Federal Capital Territory, Gombe, Imo, Jigawa, Kaduna, Kano, Katsina, Kebbi, Kogi, Kwara, Lagos, Nasarawa, Niger, Ogun, Ondo, Osun, Oyo, Plateau, Rivers, Sokoto, Taraba, Yobe, Zamfara".split(", "),
  "Pakistan": "Azad Jammu and Kashmir, Balochistan, Gilgit-Baltistan, Islamabad Capital Territory, Khyber Pakhtunkhwa, Punjab, Sindh".split(", "),
  "Philippines": "BARMM, Bicol Region, Cagayan Valley, Calabarzon, Caraga, Central Luzon, Central Visayas, Cordillera Administrative Region, Davao Region, Eastern Visayas, Ilocos Region, Mimaropa, National Capital Region, Northern Mindanao, Soccsksargen, Western Visayas, Zamboanga Peninsula".split(", "),
  "South Africa": "Eastern Cape, Free State, Gauteng, KwaZulu-Natal, Limpopo, Mpumalanga, North West, Northern Cape, Western Cape".split(", "),
  "United Arab Emirates": "Abu Dhabi, Ajman, Dubai, Fujairah, Ras Al Khaimah, Sharjah, Umm Al Quwain".split(", "),
  "United Kingdom": "England, Northern Ireland, Scotland, Wales".split(", "),
  "United States": "Alabama, Alaska, Arizona, Arkansas, California, Colorado, Connecticut, Delaware, District of Columbia, Florida, Georgia, Hawaii, Idaho, Illinois, Indiana, Iowa, Kansas, Kentucky, Louisiana, Maine, Maryland, Massachusetts, Michigan, Minnesota, Mississippi, Missouri, Montana, Nebraska, Nevada, New Hampshire, New Jersey, New Mexico, New York, North Carolina, North Dakota, Ohio, Oklahoma, Oregon, Pennsylvania, Rhode Island, South Carolina, South Dakota, Tennessee, Texas, Utah, Vermont, Virginia, Washington, West Virginia, Wisconsin, Wyoming".split(", ")
};

const countrySelect = document.getElementById("countrySelect");
const regionSelect = document.getElementById("regionSelect");
const regionInput = document.getElementById("regionInput");
const regionHint = document.getElementById("regionHint");
const manualRegionValue = "__manual_region__";

function updateRegionOptions() {
  const country = countrySelect.value;
  const regions = regionOptionsByCountry[country];
  regionSelect.textContent = "";
  regionInput.value = "";

  if (!country) {
    regionSelect.append(new Option("Select a country first", ""));
    regionSelect.disabled = true;
    regionSelect.hidden = false;
    regionInput.hidden = true;
    regionHint.textContent = "Choose a country to load its region list.";
    return;
  }

  if (!regions) {
    regionSelect.disabled = true;
    regionSelect.hidden = true;
    regionInput.hidden = false;
    regionHint.textContent = `No preset region list for ${country}; enter a region if known.`;
    return;
  }

  regionSelect.append(new Option("Select region (optional)", ""));
  regions.slice().sort((a, b) => a.localeCompare(b)).forEach((region) => {
    regionSelect.append(new Option(region, region));
  });
  regionSelect.append(new Option("Other / enter manually", manualRegionValue));
  regionSelect.disabled = false;
  regionSelect.hidden = false;
  regionInput.hidden = true;
  regionHint.textContent = "Scroll the list to choose a state, province, or region.";
}

countrySelect.addEventListener("change", updateRegionOptions);
regionSelect.addEventListener("change", () => {
  const useManualRegion = regionSelect.value === manualRegionValue;
  regionInput.hidden = !useManualRegion;
  if (useManualRegion) regionInput.focus();
});

function escapeHTML(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function renderHeartConditionContext(patient) {
  const contextByCondition = {
    anemia: "Anemia alone does not establish heart disease and is not usually a direct cause of coronary artery disease. Severe or chronic anemia can strain the heart, particularly when heart disease already exists.",
    fit: "“Fit” is a dataset category, not a clinical assessment. It cannot confirm or rule out heart disease.",
    hypertension: "Long-term high blood pressure raises the risk of coronary artery disease and heart failure; it does not mean either condition is present.",
    highbloodpressure: "Long-term high blood pressure raises the risk of coronary artery disease and heart failure; it does not mean either condition is present.",
    diabetes: "Diabetes raises the risk of coronary artery disease and stroke, but does not diagnose either condition.",
    highcholesterol: "High LDL contributes to artery plaque and raises coronary disease and heart attack risk. This dataset label does not confirm this patient's LDL or diagnose disease.",
    kidneydisease: "Chronic kidney disease is associated with higher cardiovascular risk, including coronary artery disease and heart failure.",
    heartdisease: "This is a reported prior diagnosis; the specific type and clinical confirmation are not provided here."
  };
  const reportedConditions = [
    ...(patient.targetCondition ? [{ value: String(patient.targetCondition), source: "Supplied dataset label" }] : []),
    ...(Array.isArray(patient.conditions)
      ? patient.conditions.map((value) => ({ value: String(value), source: "Reported medical history" }))
      : [])
  ];
  const entries = reportedConditions.map(({ value, source }) => {
    const key = value.toLowerCase().replace(/[\s_-]+/g, "");
    const context = contextByCondition[key] || "This condition label alone cannot show whether someone has or will develop heart disease. Discuss its relevance with a qualified clinician.";
    return `<li><strong>${escapeHTML(source)}: ${escapeHTML(value)}</strong><p>${escapeHTML(context)}</p></li>`;
  });

  return `
    <section class="patient-condition-context">
      <h3>Condition context</h3>
      <p>General clinical associations only. These do not identify disease in this patient.</p>
      ${entries.length
        ? `<ul>${entries.join("")}</ul>`
        : "<p>No condition label or reported condition is available. Missing information does not mean there is no cardiovascular risk.</p>"}
    </section>`;
}

function renderHeartDiseaseStatus(patient) {
  const normalize = (value) => String(value || "").toLowerCase().replace(/[\s_-]+/g, "");
  const hasReportedHistory = Array.isArray(patient.conditions) &&
    patient.conditions.some((condition) => normalize(condition) === "heartdisease");
  const heartDiseaseLabels = new Set(["heartdisease", "coronaryarterydisease", "cardiovasculardisease"]);
  const hasHeartDiseaseLabel = heartDiseaseLabels.has(normalize(patient.targetCondition));
  const status = hasReportedHistory
    ? "Heart disease reported in history; type not confirmed."
    : hasHeartDiseaseLabel
    ? "Heart disease appears as a dataset label; not independently verified."
    : "No heart-disease diagnosis recorded.";
  const explanation = hasReportedHistory
    ? "The record reports a prior diagnosis, but does not include its exact type or independent clinical confirmation."
    : hasHeartDiseaseLabel
    ? "The dataset label does not provide a verified diagnosis or clinical subtype."
    : "The dataset has no heart-disease outcome field. No diagnosis recorded is not confirmation that disease is absent; status remains unknown.";

  return `
    <section class="patient-heart-status" aria-labelledby="patientHeartStatusTitle">
    <h3 id="patientHeartStatusTitle">Heart disease status</h3>
    <strong>${escapeHTML(status)}</strong>
    <p>${escapeHTML(explanation)}</p>
    </section>`;
}

function analyzePatient(patient) {
  const factors = [];

  if (Number.isFinite(patient.age) && patient.age >= 65) factors.push({ name: "Older age", impact: "moderate", detail: `${patient.age} years` });

  if (Number.isFinite(patient.systolic) && Number.isFinite(patient.diastolic) && (patient.systolic >= 140 || patient.diastolic >= 90)) {
    factors.push({ name: "Blood pressure reading needs review", impact: "high", detail: `${patient.systolic}/${patient.diastolic} mmHg` });
  } else if ((Number.isFinite(patient.systolic) && patient.systolic >= 130) || (Number.isFinite(patient.diastolic) && patient.diastolic >= 80)) {
    factors.push({ name: "Elevated blood pressure reading", impact: "moderate", detail: `${patient.systolic}/${patient.diastolic} mmHg` });
  }

  if (Number.isFinite(patient.ldl) && patient.ldl >= 190) factors.push({ name: "Markedly elevated LDL-C", impact: "high", detail: `${patient.ldl} mg/dL` });
  else if (Number.isFinite(patient.ldl) && patient.ldl >= 160) factors.push({ name: "Elevated LDL-C", impact: "moderate", detail: `${patient.ldl} mg/dL` });

  if (Number.isFinite(patient.hdl) && patient.hdl < 40) factors.push({ name: "Low HDL-C", impact: "moderate", detail: `${patient.hdl} mg/dL` });
  if (Number.isFinite(patient.triglycerides) && patient.triglycerides >= 500) factors.push({ name: "Very high triglycerides", impact: "high", detail: `${patient.triglycerides} mg/dL` });
  else if (Number.isFinite(patient.triglycerides) && patient.triglycerides >= 150) factors.push({ name: "Elevated triglycerides", impact: "moderate", detail: `${patient.triglycerides} mg/dL` });
  if (Number.isFinite(patient.hba1c) && patient.hba1c >= 6.5) factors.push({ name: "HbA1c needs clinical review", impact: "high", detail: `${patient.hba1c}%` });

  if (Number.isFinite(patient.bmi) && patient.bmi >= 30) factors.push({ name: "BMI in obesity range", impact: "moderate", detail: `${patient.bmi}` });

  if (Number.isFinite(patient.glucose) && patient.glucose >= 126) factors.push({ name: "High fasting glucose", impact: "high", detail: `${patient.glucose} mg/dL` });

  if (patient.smoker === 1) factors.push({ name: "Current tobacco use", impact: "high", detail: "Reported" });
  if (patient.family === 1) factors.push({ name: "Family history", impact: "moderate", detail: patient.familyHistoryDetails || "Reported" });
  if (patient.conditions?.includes("Heart disease")) factors.push({ name: "Previously diagnosed heart disease", impact: "high", detail: "Self-reported; verify in clinical history" });
  if (patient.conditions?.includes("Diabetes")) factors.push({ name: "Previously diagnosed diabetes", impact: "moderate", detail: "Self-reported; verify in clinical history" });
  if (patient.conditions?.includes("Kidney disease")) factors.push({ name: "Previously diagnosed kidney disease", impact: "moderate", detail: "Self-reported; verify in clinical history" });
  if (patient.conditions?.includes("High blood pressure")) factors.push({ name: "Previously diagnosed high blood pressure", impact: "moderate", detail: "Self-reported; verify in clinical history" });

  return factors.sort((a, b) => ({ high: 3, moderate: 2, low: 1 }[b.impact] - { high: 3, moderate: 2, low: 1 }[a.impact]));
}

function dietContext(patient) {
  const insights = [];
  const often = (value) => /most days|daily|often|frequent/i.test(value || "");
  const flags = analyzePatient(patient);
  const hasBloodPressureFlag = flags.some((factor) => ["Blood pressure reading needs review", "Elevated blood pressure reading"].includes(factor.name));
  const hasLdlFlag = flags.some((factor) => factor.name.includes("LDL-C"));
  const hasGlucoseFlag = flags.some((factor) => ["HbA1c needs clinical review", "High fasting glucose"].includes(factor.name));

  if (often(patient.sodiumFrequency) && hasBloodPressureFlag) {
    insights.push(localizedAgentReply(
      "Agar high-sodium foods aksar lete hain aur BP flag aaya hai, to clinician se dono par baat karna useful ho sakta hai. Isse yeh prove nahi hota ki diet se reading badhi.",
      "If you often eat high-sodium foods and a blood pressure flag was triggered, it may be useful to discuss both with a clinician. This does not prove that diet caused the reading.",
      "यदि आप अक्सर अधिक सोडियम वाले खाद्य पदार्थ खाते हैं और रक्तचाप का समीक्षा संकेत मिला है, तो दोनों विषयों पर चिकित्सक से चर्चा करना उपयोगी हो सकता है। इससे यह साबित नहीं होता कि भोजन के कारण रक्तचाप बढ़ा।"
    ));
  }
  if (often(patient.saturatedFatFrequency) && hasLdlFlag) {
    insights.push(localizedAgentReply(
      "Agar saturated-fat foods aksar lete hain aur LDL-C result bhi available hai, to clinician ya dietitian se apne liye sahi guidance pooch sakte hain. Yeh causal conclusion nahi hai.",
      "If you often eat foods high in saturated fat and an LDL-C result is available, ask a clinician or dietitian for guidance suited to you. This is not a causal conclusion.",
      "यदि आप अक्सर संतृप्त वसा वाले खाद्य पदार्थ खाते हैं और LDL-C का परिणाम उपलब्ध है, तो अपने लिए उचित सलाह किसी चिकित्सक या आहार विशेषज्ञ से लें। इससे कारण-संबंध सिद्ध नहीं होता।"
    ));
  }
  if (often(patient.sugaryDrinkFrequency) && hasGlucoseFlag) {
    insights.push(localizedAgentReply(
      "Sugary drinks aksar peene aur glucose-related result ke baare mein clinician ya dietitian se baat kar sakte hain. Result ko clinical context mein samajhna chahiye; yeh diagnosis nahi hai.",
      "You can discuss frequent sugary-drink intake and the glucose-related result with a clinician or dietitian. The result should be understood in clinical context; it is not a diagnosis.",
      "मीठे पेय अक्सर पीने और ग्लूकोज़ से जुड़े परिणाम के बारे में चिकित्सक या आहार विशेषज्ञ से चर्चा करें। परिणाम को चिकित्सकीय संदर्भ में समझना चाहिए; यह निदान नहीं है।"
    ));
  }
  if (Number.isFinite(patient.fruitVegServings) && patient.fruitVegServings < 5) {
    insights.push(localizedAgentReply(
      `Reported fruit/vegetable intake lagbhag ${patient.fruitVegServings} servings roz hai. General targets jagah aur individual needs ke hisaab se badalte hain; clinician/dietitian se practical options poochhein.`,
      `Reported fruit and vegetable intake is about ${patient.fruitVegServings} servings per day. General targets vary by location and individual needs; ask a clinician or dietitian about practical options.`,
      `दर्ज जानकारी के अनुसार फल और सब्ज़ियों का सेवन लगभग ${patient.fruitVegServings} सर्विंग प्रतिदिन है। सामान्य लक्ष्य स्थान और व्यक्तिगत ज़रूरतों के अनुसार बदलते हैं; व्यावहारिक विकल्पों के लिए चिकित्सक या आहार विशेषज्ञ से पूछें।`
    ));
  }
  return insights;
}

function reviewBand(patient) {
  const flagCount = analyzePatient(patient).length;
  return flagCount >= 3 ? "High" : flagCount > 0 ? "Moderate" : "Low";
}

function openFirstSearchResult(inputId) {
  const input = document.getElementById(inputId);
  if (!input) return;
  const query = input.value.trim().toLowerCase();
  if (!query) return;
  const matches = patients.filter((patient) =>
    `${patient.name} ${patient.id}`.toLowerCase().includes(query));
  if (matches.length === 1) {
    openPatientProfile(matches[0].id);
  } else if (matches.length > 0) {
    openPatientProfile(matches[0].id);
  }
}

function formatValue(value) {
  return value === null || value === undefined || value === "" ? "—" : escapeHTML(value);
}

function missingFields(patient) {
  return ["age", "sex", "systolic", "diastolic", "ldl", "hdl", "hba1c", "triglycerides", "hemoglobin", "mcv", "bmi", "glucose", "smoker", "family"]
    .filter((key) => patient[key] === null || patient[key] === undefined || patient[key] === "");
}

function renderPatients() {
  let filtered = patients.filter((patient) => {
    const levelMatch = activeFilter === "all" || reviewBand(patient) === activeFilter;
    const searchMatch = patient.name.toLowerCase().includes(searchTerm) ||
      patient.id.toLowerCase().includes(searchTerm);
    return levelMatch && searchMatch;
  });
  filtered = [...filtered].sort((a, b) => analyzePatient(b).length - analyzePatient(a).length);
  const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize));
  currentPage = Math.min(currentPage, pageCount);
  const start = (currentPage - 1) * pageSize;
  const visible = filtered.slice(start, start + pageSize);
  const rows = document.getElementById("patientRows");
  rows.innerHTML = visible.map((patient) => `
    <tr>
      <td><div class="patient-cell"><span class="patient-avatar">${escapeHTML(patient.initials)}</span><div><strong>${escapeHTML(patient.name)}</strong><small>${escapeHTML(patient.id)}</small></div></div></td>
      <td>${formatValue(patient.age)} yrs / ${formatValue(patient.sex)}</td>
      <td>${formatValue(patient.systolic)}/${formatValue(patient.diastolic)} mmHg</td>
      <td><strong style="color:#56647a">${formatValue(patient.ldl)} / ${formatValue(patient.hdl)}</strong><br><small style="color:#9aa4b3">LDL-C / HDL-C mg/dL</small></td>
      <td>${formatValue(patient.targetCondition)}</td>
      <td><span class="badge ${reviewBand(patient).toLowerCase()}">${analyzePatient(patient).length} flags</span></td>
      <td><button class="row-action" type="button" data-patient="${escapeHTML(patient.id)}" aria-label="Open ${escapeHTML(patient.name)}">›</button></td>
    </tr>`).join("");

  document.getElementById("showingText").textContent = filtered.length
    ? `Showing ${start + 1}–${start + visible.length} of ${filtered.length} patients`
    : "No matching patients";
  renderPatientPagination(pageCount);
  renderPatientDirectory();
  renderSummary();
}

function renderPatientPagination(pageCount) {
  const pagination = document.getElementById("patientPagination");
  const firstPage = Math.max(1, currentPage - 2);
  const lastPage = Math.min(pageCount, currentPage + 2);
  const pageButtons = [];
  for (let page = firstPage; page <= lastPage; page += 1) {
    pageButtons.push(`<button type="button" data-page-number="${page}" class="${page === currentPage ? "page-active" : ""}" aria-current="${page === currentPage ? "page" : "false"}">${page}</button>`);
  }
  pagination.innerHTML = `<button type="button" data-page-number="${Math.max(1, currentPage - 1)}" aria-label="Previous page" ${currentPage === 1 ? "disabled" : ""}>‹</button>${pageButtons.join("")}<button type="button" data-page-number="${Math.min(pageCount, currentPage + 1)}" aria-label="Next page" ${currentPage === pageCount ? "disabled" : ""}>›</button>`;
}

function renderPatientDirectory() {
  const search = (document.getElementById("patientsSearch")?.value || "").trim().toLowerCase();
  const directoryRows = document.getElementById("allPatientRows");
  if (!directoryRows) return;
  const filtered = patients.filter((patient) => `${patient.name} ${patient.id}`.toLowerCase().includes(search))
    .sort((a, b) => analyzePatient(b).length - analyzePatient(a).length);
  const pageCount = Math.max(1, Math.ceil(filtered.length / directoryPageSize));
  directoryPage = Math.min(directoryPage, pageCount);
  const start = (directoryPage - 1) * directoryPageSize;
  const visible = filtered.slice(start, start + directoryPageSize);
  directoryRows.innerHTML = visible.map((patient) => `
    <tr>
      <td><div class="patient-cell"><span class="patient-avatar">${escapeHTML(patient.initials)}</span><div><strong>${escapeHTML(patient.name)}</strong><small>${escapeHTML(patient.id)}</small></div></div></td>
      <td>${formatValue(patient.age)} yrs / ${formatValue(patient.sex)}</td>
      <td>${formatValue(patient.systolic)}/${formatValue(patient.diastolic)} mmHg</td>
      <td>${formatValue(patient.ldl)} / ${formatValue(patient.hdl)} mg/dL</td>
      <td>${formatValue(patient.targetCondition)}</td>
      <td><span class="badge ${reviewBand(patient).toLowerCase()}">${analyzePatient(patient).length} flags</span></td>
      <td><button class="row-action" type="button" data-patient="${escapeHTML(patient.id)}" aria-label="Open ${escapeHTML(patient.name)}">Open</button></td>
    </tr>`).join("");
  document.getElementById("directoryShowingText").textContent = filtered.length
    ? `Showing ${start + 1}–${start + visible.length} of ${filtered.length} records · Page ${directoryPage} of ${pageCount}`
    : "No matching records";
  document.getElementById("directoryPagination").innerHTML = pageCount > 1
    ? `<button type="button" data-directory-page="${directoryPage - 1}" aria-label="Previous page" ${directoryPage === 1 ? "disabled" : ""}>‹</button><button type="button" data-directory-page="${directoryPage + 1}" aria-label="Next page" ${directoryPage === pageCount ? "disabled" : ""}>›</button>`
    : "";
}

const conditionMarkerFields = [
  { key: "glucose", label: "Blood glucose", unit: "mg/dL" },
  { key: "hba1c", label: "HbA1c", unit: "%" },
  { key: "systolic", label: "Systolic BP", unit: "mmHg" },
  { key: "diastolic", label: "Diastolic BP", unit: "mmHg" },
  { key: "ldl", label: "LDL", unit: "mg/dL" },
  { key: "hdl", label: "HDL", unit: "mg/dL" },
  { key: "triglycerides", label: "Triglycerides", unit: "mg/dL" },
  { key: "hemoglobin", label: "Haemoglobin", unit: "g/dL" },
  { key: "mcv", label: "MCV", unit: "fL" }
];

const conditionPredictionFields = [
  { key: "glucose", apiField: "Blood_glucose" },
  { key: "hba1c", apiField: "HbA1C" },
  { key: "systolic", apiField: "Systolic_BP" },
  { key: "diastolic", apiField: "Diastolic_BP" },
  { key: "ldl", apiField: "LDL" },
  { key: "hdl", apiField: "HDL" },
  { key: "triglycerides", apiField: "Triglycerides" },
  { key: "hemoglobin", apiField: "Haemoglobin" },
  { key: "mcv", apiField: "MCV" }
];

const demoScenarios = {
  "multiple-flags": {
    label: "Several measurements to review",
    fields: {
      name: "Fictional Demo Case A",
      age: "68",
      sex: "Female",
      smoker: "1",
      family: "1",
      glucose: "132",
      hba1c: "6.8",
      systolic: "148",
      diastolic: "94",
      ldl: "198",
      hdl: "36",
      triglycerides: "232"
    }
  },
  "follow-up": {
    label: "A few measurements available",
    fields: {
      name: "Fictional Demo Case B",
      age: "52",
      sex: "Male",
      glucose: "110",
      hba1c: "5.7",
      systolic: "132",
      diastolic: "82",
      ldl: "168",
      hdl: "48",
      triglycerides: "140"
    }
  },
  incomplete: {
    label: "Sparse record with missing data",
    fields: {
      name: "Fictional Demo Case C",
      age: "37",
      sex: "Female",
      systolic: "118",
      diastolic: "76",
      hdl: "54"
    }
  }
};

function medianForRecords(records, field) {
  const values = records
    .map((record) => record[field])
    .filter((value) => value !== null && value !== undefined && value !== "" && Number.isFinite(Number(value)))
    .map(Number)
    .sort((a, b) => a - b);
  if (!values.length) return null;
  const middle = Math.floor(values.length / 2);
  return {
    value: values.length % 2 ? values[middle] : (values[middle - 1] + values[middle]) / 2,
    count: values.length
  };
}

function quantile(sortedValues, fraction) {
  const position = (sortedValues.length - 1) * fraction;
  const lowerIndex = Math.floor(position);
  const upperIndex = Math.ceil(position);
  const weight = position - lowerIndex;
  return sortedValues[lowerIndex] * (1 - weight) + sortedValues[upperIndex] * weight;
}

function renderRiskDashboard(profile) {
  const availableFields = conditionMarkerFields.filter(({ key }) => Number.isFinite(profile[key]));
  const dashboard = document.getElementById("riskDashboard");
  const metricSelect = document.getElementById("riskMetricSelect");
  dashboard.hidden = false;
  document.getElementById("riskDashboardTitle").textContent = `Comparison for ${profile.name}`;
  document.getElementById("riskDatasetSummary").textContent =
    `${patients.length.toLocaleString()} loaded records used for aggregate comparison.`;
  const demoNote = document.getElementById("riskDemoNote");
  demoNote.hidden = !profile.demoScenario;
  demoNote.textContent = profile.demoScenario
    ? `Fictional demo scenario: ${profile.demoScenario}. This is not a real patient record.`
    : "";
  document.getElementById("riskPatientMeasures").innerHTML = `
    <div><span>Age</span><strong>${Number.isFinite(profile.age) ? `${profile.age} years` : "Not entered"}</strong></div>
    <div><span>Sex</span><strong>${profile.sex ? escapeHTML(profile.sex) : "Not entered"}</strong></div>
    <div><span>Current tobacco use</span><strong>${profile.smoker === 1 ? "Reported" : profile.smoker === 0 ? "No" : "Not entered"}</strong></div>
    <div><span>Family history</span><strong>${profile.family === 1 ? "Reported" : profile.family === 0 ? "No" : "Not entered"}</strong></div>
    <div><span>Previously diagnosed conditions</span><strong>${profile.conditions.length ? profile.conditions.map(escapeHTML).join(", ") : "Not entered"}</strong></div>
    ${conditionMarkerFields.map(({ key, label, unit }) => `
    <div><span>${escapeHTML(label)}</span><strong>${Number.isFinite(profile[key])
      ? `${new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(profile[key])} ${escapeHTML(unit)}`
      : "Not entered"}</strong></div>`).join("")}`;
  const reviewFlags = analyzePatient(profile);
  const factorContext = {
    "Older age": "Age is a non-modifiable factor; it does not determine an individual's outcome.",
    "Blood pressure reading needs review": "Persistently high blood pressure can strain the heart and arteries. A single reading is not a diagnosis.",
    "Elevated blood pressure reading": "Repeated blood pressure readings are more informative than one measurement; discuss the result in context.",
    "Markedly elevated LDL-C": "LDL-C can contribute to plaque buildup in arteries; interpret with the full lipid profile and clinical history.",
    "Elevated LDL-C": "LDL-C is one part of cardiovascular prevention discussions; interpret with the full lipid profile and clinical history.",
    "Low HDL-C": "HDL-C is one part of the lipid picture and is not, by itself, a diagnosis or treatment target.",
    "Very high triglycerides": "Triglycerides should be interpreted with fasting status and the complete lipid profile.",
    "Elevated triglycerides": "Triglycerides can accompany metabolic risk; interpret them with the complete lipid profile and clinical context.",
    "HbA1c needs clinical review": "HbA1c relates to longer-term blood glucose; a clinician should confirm and interpret the result.",
    "BMI in obesity range": "BMI is a screening measure, not a diagnosis; it does not describe every aspect of body composition or health.",
    "High fasting glucose": "High fasting glucose may be relevant to diabetes and vascular health; confirm fasting status and discuss clinically.",
    "Current tobacco use": "Tobacco use is an established cardiovascular risk factor.",
    "Family history": "Early heart disease in close relatives can be relevant; family history does not determine an individual's outcome.",
    "Previously diagnosed heart disease": "A reported prior diagnosis needs verification and clinical follow-up; this review does not assess disease status.",
    "Previously diagnosed diabetes": "Diabetes is an established cardiovascular risk factor; review control and care with a clinician.",
    "Previously diagnosed kidney disease": "Kidney disease can affect cardiovascular health and should be interpreted with the treating clinician.",
    "Previously diagnosed high blood pressure": "A prior diagnosis is relevant history; review current readings and care with a clinician."
  };
  document.getElementById("riskProfileFlags").innerHTML = `
    <h4>Transparent review flags—not a risk score</h4>
    <p>Age 65 or older produces an age-related prompt. Reported history and measurements can prompt discussion, but are not weighted into a personal risk estimate. Sex is context only and does not change these flags.</p>
    ${reviewFlags.length
      ? `<ul>${reviewFlags.map((factor) => `<li class="risk-profile-flag ${escapeHTML(factor.impact)}"><div><strong>${escapeHTML(factor.name)}</strong><small>${escapeHTML(factorContext[factor.name] || "Discuss this information with a qualified clinician.")}</small></div><span>${escapeHTML(factor.detail)}</span></li>`).join("")}</ul>`
      : '<p>No configured review flags were triggered by the values provided. This does not mean heart-disease risk is low.</p>'}`;

  const currentMetric = metricSelect.value;
  metricSelect.innerHTML = availableFields.map(({ key, label }) =>
    `<option value="${escapeHTML(key)}">${escapeHTML(label)}</option>`).join("");
  metricSelect.value = availableFields.some(({ key }) => key === currentMetric)
    ? currentMetric
    : availableFields[0]?.key || "";
  renderRiskComparisonChart(profile);
}

function renderRiskComparisonChart(profile) {
  const metricSelect = document.getElementById("riskMetricSelect");
  const field = conditionMarkerFields.find(({ key }) => key === metricSelect.value);
  const chart = document.getElementById("riskComparisonChart");
  const stats = document.getElementById("riskComparisonStats");
  if (!field) {
    chart.setAttribute("viewBox", "0 0 760 130");
    chart.setAttribute("aria-label", "No health measurement entered for dataset comparison.");
    chart.innerHTML = '<text x="20" y="40">No health measurement entered for dataset comparison.</text>';
    stats.innerHTML = "";
    return;
  }

  const cohort = patients.map((patient) => patient[field.key])
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  if (!cohort.length) {
    chart.setAttribute("viewBox", "0 0 760 130");
    chart.setAttribute("aria-label", `No dataset values available for ${field.label}.`);
    chart.innerHTML = `<text x="24" y="50">No dataset values are available for ${escapeHTML(field.label)}.</text>`;
    stats.innerHTML = '<p class="empty-state">No comparison records contain this measure.</p>';
    return;
  }

  const value = profile[field.key];
  const minimum = cohort[0];
  const maximum = cohort[cohort.length - 1];
  const firstQuartile = quantile(cohort, 0.25);
  const median = quantile(cohort, 0.5);
  const thirdQuartile = quantile(cohort, 0.75);
  const plotMinimum = Math.min(minimum, value);
  const plotMaximum = Math.max(maximum, value);
  const padding = (plotMaximum - plotMinimum) * 0.06 || Math.max(Math.abs(plotMinimum) * 0.05, 1);
  const axisMinimum = plotMinimum - padding;
  const axisMaximum = plotMaximum + padding;
  const xStart = 50;
  const xEnd = 710;
  const xPosition = (number) => xStart + ((number - axisMinimum) / (axisMaximum - axisMinimum)) * (xEnd - xStart);
  const patientX = xPosition(value);
  const percentile = cohort.filter((item) => item <= value).length / cohort.length * 100;
  const format = (number) => new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(number);

  chart.setAttribute("viewBox", "0 0 760 165");
  chart.setAttribute("aria-label", `${profile.name}'s ${field.label}: entered value ${format(value)} ${field.unit}; dataset median ${format(median)} ${field.unit}; middle 50 percent from ${format(firstQuartile)} to ${format(thirdQuartile)}.`);
  chart.innerHTML = `
    <title>${escapeHTML(profile.name)} compared with other dataset records for ${escapeHTML(field.label)}</title>
    <line x1="${xPosition(minimum)}" y1="85" x2="${xPosition(maximum)}" y2="85" class="risk-range-line" />
    <line x1="${xPosition(minimum)}" y1="76" x2="${xPosition(minimum)}" y2="94" class="risk-range-line" />
    <line x1="${xPosition(maximum)}" y1="76" x2="${xPosition(maximum)}" y2="94" class="risk-range-line" />
    <rect x="${xPosition(firstQuartile)}" y="66" width="${Math.max(1, xPosition(thirdQuartile) - xPosition(firstQuartile))}" height="38" rx="4" class="risk-iqr-box" />
    <line x1="${xPosition(median)}" y1="66" x2="${xPosition(median)}" y2="104" class="risk-median-line" />
    <line x1="${patientX}" y1="37" x2="${patientX}" y2="63" class="risk-patient-stem" />
    <circle cx="${patientX}" cy="30" r="7" class="risk-patient-point"><title>${escapeHTML(profile.name)}: ${format(value)} ${escapeHTML(field.unit)}</title></circle>
    <line x1="${xStart}" y1="119" x2="${xEnd}" y2="119" class="risk-axis" />
    <line x1="${xStart}" y1="115" x2="${xStart}" y2="123" class="risk-axis" />
    <line x1="${xEnd}" y1="115" x2="${xEnd}" y2="123" class="risk-axis" />
    <text x="${xStart}" y="145" text-anchor="start" class="risk-axis-label">${format(axisMinimum)} ${escapeHTML(field.unit)}</text>
    <text x="${xEnd}" y="145" text-anchor="end" class="risk-axis-label">${format(axisMaximum)} ${escapeHTML(field.unit)}</text>`;
  stats.innerHTML = `
    <div><span>Entered value</span><strong>${format(value)} ${escapeHTML(field.unit)}</strong></div>
    <div><span>Other-record median</span><strong>${format(median)} ${escapeHTML(field.unit)}</strong></div>
    <div><span>Middle 50% of records</span><strong>${format(firstQuartile)}–${format(thirdQuartile)} ${escapeHTML(field.unit)}</strong></div>
    <div><span>Position in dataset</span><strong>${percentile.toFixed(1)}th percentile</strong></div>`;
}

function renderSummary() {
  const bands = { High: 0, Moderate: 0, Low: 0 };
  let missingCount = 0;
  patients.forEach((patient) => {
    bands[reviewBand(patient)] += 1;
    missingCount += missingFields(patient).length;
  });
  document.getElementById("totalPatients").textContent = String(patients.length);
  document.getElementById("highRisk").textContent = String(bands.High);
  document.getElementById("reviewCount").textContent = String(bands.Moderate);
  document.getElementById("avgRisk").textContent = String(missingCount);
  document.getElementById("allCount").textContent = String(patients.length);
  document.getElementById("tabHighCount").textContent = String(bands.High);
  document.getElementById("tabModerateCount").textContent = String(bands.Moderate);
  document.getElementById("tabLowCount").textContent = String(bands.Low);
  document.getElementById("lowCount").textContent = String(bands.Low);
  document.getElementById("moderateCount").textContent = String(bands.Moderate);
  document.getElementById("highCount").textContent = String(bands.High);
  document.querySelector(".donut strong").textContent = String(patients.length);
  document.querySelector(".donut").style.background = patients.length
    ? `conic-gradient(#47a77a 0 ${bands.Low / patients.length * 100}%, #d9a441 ${bands.Low / patients.length * 100}% ${(bands.Low + bands.Moderate) / patients.length * 100}%, #d85d68 ${(bands.Low + bands.Moderate) / patients.length * 100}% 100%)`
    : "#edf1f5";
  document.getElementById("reportTotal").textContent = String(patients.length);
  document.getElementById("reportHigh").textContent = String(bands.High);
  document.getElementById("reportMissing").textContent = String(missingCount);
  document.getElementById("datasetSource").textContent = datasetSource;
  const conditionGroups = new Map();
  patients.forEach((patient) => {
    const label = String(patient.targetCondition || "").trim();
    if (!label) return;
    if (!conditionGroups.has(label)) conditionGroups.set(label, []);
    conditionGroups.get(label).push(patient);
  });
  renderCvdFactorSummary(conditionGroups);
  document.getElementById("targetSummary").innerHTML = conditionGroups.size
    ? Array.from(conditionGroups.entries()).map(([label, records]) => [label, records.length]).sort((a, b) => b[1] - a[1])
      .map(([label, count]) => `<span class="target-chip">${escapeHTML(label)}<strong>${count}</strong></span>`).join("")
    : '<span class="empty-state">No target labels were included in the loaded data.</span>';
  document.getElementById("conditionMarkerSummary").innerHTML = conditionGroups.size
    ? Array.from(conditionGroups.entries()).sort((a, b) => a[0].localeCompare(b[0]))
      .map(([label, records]) => {
        const markerRows = conditionMarkerFields.map(({ key, label: markerLabel, unit }) => {
          const summary = medianForRecords(records, key);
          const displayedValue = summary
            ? new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(summary.value)
            : "No data";
          const sampleCount = summary ? `n=${summary.count}` : "n=0";
          return `<div><dt>${escapeHTML(markerLabel)}</dt><dd>${displayedValue} ${summary ? escapeHTML(unit) : ""}<small>${sampleCount}</small></dd></div>`;
        }).join("");
        return `<article class="condition-profile"><h4>${escapeHTML(label)}</h4><p>${records.length} records</p><dl>${markerRows}</dl></article>`;
      }).join("")
    : '<span class="empty-state">No labeled records are available for this summary.</span>';
  const alertPatients = patients.filter((patient) => analyzePatient(patient).length > 0)
    .sort((a, b) => analyzePatient(b).length - analyzePatient(a).length).slice(0, 3);
  document.getElementById("alertCount").textContent = `${alertPatients.length} shown`;
  document.getElementById("alertList").innerHTML = alertPatients.map((patient) => {
    const factor = analyzePatient(patient)[0];
    return `<button type="button" class="alert-item" data-patient="${escapeHTML(patient.id)}"><span class="alert-icon ${factor.impact === "high" ? "red-bg" : "amber-bg"}">!</span><span><strong>${escapeHTML(patient.name)}</strong><small>${escapeHTML(factor.name)}</small></span><b>${escapeHTML(factor.detail)}</b></button>`;
  }).join("") || '<p class="empty-state">No flagged values in the loaded records.</p>';
  document.getElementById("agentContext").innerHTML = `<span>Workspace ka context</span><strong>${patients.length} records · ${bands.High} mein multiple flags</strong>`;
  document.querySelector(".notice-banner strong").textContent = currentUser
    ? `${datasetSource} dataset`
    : "Public dashboard";
  document.querySelector(".notice-banner span").textContent = currentUser
    ? patients.length
      ? "Review flags describe only the available fields. They are not a diagnosis or a validated heart-disease risk estimate."
      : "No patient records are available for this account yet."
    : `Loaded ${patients.length.toLocaleString()} records from ${datasetSource}.`;
}

function renderCvdFactorSummary(conditionGroups) {
  const factorSummary = document.getElementById("cvdFactorSummary");
  const conditionSummary = document.getElementById("cvdConditionCounts");
  if (!factorSummary || !conditionSummary) return;

  const factors = [
    {
    label: "Blood pressure",
    threshold: "Systolic ≥130 or diastolic ≥80 mmHg",
    hasMeasurement: (patient) => Number.isFinite(patient.systolic) || Number.isFinite(patient.diastolic),
    meetsPrompt: (patient) => patient.systolic >= 130 || patient.diastolic >= 80,
    context: "Persistently high blood pressure is an established cardiovascular risk factor; one reading is not a diagnosis."
    },
    {
    label: "LDL cholesterol",
    threshold: "LDL-C ≥160 mg/dL",
    hasMeasurement: (patient) => Number.isFinite(patient.ldl),
    meetsPrompt: (patient) => patient.ldl >= 160,
    context: "Elevated LDL can contribute to artery plaque; interpret it with the full lipid profile and clinical history."
    },
    {
    label: "HbA1c",
    threshold: "HbA1c ≥6.5%",
    hasMeasurement: (patient) => Number.isFinite(patient.hba1c),
    meetsPrompt: (patient) => patient.hba1c >= 6.5,
    context: "Diabetes is an established cardiovascular risk factor; an HbA1c result needs clinical interpretation and confirmation."
    },
    {
    label: "HDL cholesterol",
    threshold: "HDL-C <40 mg/dL",
    hasMeasurement: (patient) => Number.isFinite(patient.hdl),
    meetsPrompt: (patient) => patient.hdl < 40,
    context: "HDL is interpreted as part of the lipid profile; an isolated value is not a diagnosis."
    },
    {
    label: "Triglycerides",
    threshold: "Triglycerides ≥150 mg/dL",
    hasMeasurement: (patient) => Number.isFinite(patient.triglycerides),
    meetsPrompt: (patient) => patient.triglycerides >= 150,
    context: "Elevated triglycerides can accompany metabolic risk; consider fasting status and the complete lipid profile."
    }
  ];
  const formatCount = (value) => Number(value).toLocaleString();
  factorSummary.innerHTML = patients.length
    ? factors.map((factor) => {
    const available = patients.filter(factor.hasMeasurement);
    const flagged = available.filter(factor.meetsPrompt).length;
    const percentage = available.length ? `${(flagged / available.length * 100).toFixed(1)}%` : "Not available";
    return `<article class="cvd-factor-card">
      <h4>${escapeHTML(factor.label)}</h4>
      <strong>${percentage}</strong>
      <span>${formatCount(flagged)} of ${formatCount(available.length)} measured records</span>
      <small>Dashboard review prompt: ${escapeHTML(factor.threshold)}</small>
      <p>${escapeHTML(factor.context)}</p>
    </article>`;
    }).join("")
    : '<p class="empty-state">No dataset records are available for this summary.</p>';
  conditionSummary.innerHTML = conditionGroups.size
    ? Array.from(conditionGroups.entries())
    .sort((a, b) => b[1].length - a[1].length)
    .map(([label, records]) => `<span class="target-chip">${escapeHTML(label)}<strong>${formatCount(records.length)}</strong></span>`)
    .join("")
    : '<span class="empty-state">No supplied condition labels are available.</span>';
}

function openPatientProfile(identifier) {
  const patient = patients.find((item) => item.id === identifier) || patients.find((item) => item.name === identifier);
  if (!patient) {
    showRegistrationPrompt(identifier);
    return;
  }
  selectedPatient = patient;
  const recordValue = (value) => Array.isArray(value)
    ? value.length ? value.map(escapeHTML).join(", ") : "—"
    : formatValue(value);
  const recordYesNo = (value) => value === 1 || value === "1" || value === true
    ? "Yes"
    : value === 0 || value === "0" || value === false ? "No" : value;
  const missingFieldLabels = {
    age: "Age",
    sex: "Sex",
    systolic: "Systolic blood pressure",
    diastolic: "Diastolic blood pressure",
    ldl: "LDL-C",
    hdl: "HDL-C",
    hba1c: "HbA1c",
    triglycerides: "Triglycerides",
    hemoglobin: "Haemoglobin",
    mcv: "MCV",
    bmi: "BMI",
    glucose: "Blood glucose",
    smoker: "Current tobacco use",
    family: "Family history"
  };
  const missingItems = missingFields(patient).map((field) => missingFieldLabels[field] || field);
  const reviewFactors = analyzePatient(patient);
  const recordSections = [
    {
      title: "Patient information",
      fields: [
        { label: "Record ID", value: patient.id },
        { label: "Age", value: patient.age, unit: " years" },
        { label: "Sex", value: patient.sex },
        { label: "Country", value: patient.country },
        { label: "Region", value: patient.region }
      ]
    },
    {
      title: "Reported concern and history",
      fields: [
        { label: "Concern", value: patient.problem },
        { label: "Onset", value: patient.onset },
        { label: "Symptoms", value: patient.symptoms },
        { label: "Reported conditions", value: patient.conditions },
        { label: "Family history", value: recordYesNo(patient.family) },
        { label: "Family history details", value: patient.familyHistoryDetails },
        { label: "Usual eating pattern", value: patient.dietPattern },
        { label: "Fruit / vegetable servings per day", value: patient.fruitVegServings },
        { label: "Salty / high-sodium foods", value: patient.sodiumFrequency },
        { label: "High saturated-fat foods", value: patient.saturatedFatFrequency },
        { label: "Sugary drinks", value: patient.sugaryDrinkFrequency },
        { label: "Current tobacco use", value: recordYesNo(patient.smoker) }
      ]
    },
    {
      title: "Recorded measurements",
      fields: [
        { label: "Systolic blood pressure", value: patient.systolic, unit: " mmHg" },
        { label: "Diastolic blood pressure", value: patient.diastolic, unit: " mmHg" },
        { label: "BMI", value: patient.bmi },
        { label: "LDL-C", value: patient.ldl, unit: " mg/dL" },
        { label: "HDL-C", value: patient.hdl, unit: " mg/dL" },
        { label: "Triglycerides", value: patient.triglycerides, unit: " mg/dL" },
        { label: "Blood glucose", value: patient.glucose, unit: " mg/dL" },
        { label: "HbA1c", value: patient.hba1c, unit: "%" },
        { label: "Hemoglobin", value: patient.hemoglobin, unit: " g/dL" },
        { label: "MCV", value: patient.mcv, unit: " fL" },
        { label: "Dataset condition label", value: patient.targetCondition },
        { label: "Review flags", value: `${analyzePatient(patient).length} flags` }
      ]
    },
    {
      title: "Data completeness",
      note: "Missing values are unknown; they are not assumed to be normal or low risk.",
      fields: [
        {
          label: "Tracked fields not recorded",
          value: missingItems.length ? missingItems : "No tracked fields are missing."
        }
      ]
    }
  ];
  document.getElementById("profileTitle").textContent = patient.name;
  document.getElementById("profileContent").innerHTML = `
    <div class="profile-summary"><div><strong>Record ID: ${escapeHTML(patient.id)}</strong></div></div>
    ${renderHeartDiseaseStatus(patient)}
    <section class="patient-condition-comparison" id="conditionPredictionResult" data-patient-id="${escapeHTML(patient.id)}" aria-live="polite">
      <h3>Dataset report comparison</h3>
      <p>Comparing this patient's measurements with report medians by supplied condition label.</p>
    </section>
    ${renderHeartConditionContext(patient)}
    ${recordSections.map(({ title, fields, note }) => `
      <h3>${escapeHTML(title)}</h3>
      ${note ? `<p class="profile-section-note">${escapeHTML(note)}</p>` : ""}
      <div class="profile-grid">${fields.map(({ label, value, unit = "" }) => `
        <div><span>${escapeHTML(label)}</span><strong>${recordValue(value)}${value !== null && value !== undefined && value !== "" ? escapeHTML(unit) : ""}</strong></div>`).join("")}
      </div>`).join("")}
    <section class="patient-review-panel">
      <h3>Cardiovascular factor review</h3>
      <p>Persistent high blood pressure and elevated LDL are established cardiovascular risk factors. Low HDL is associated with risk but is not a diagnosis; high HDL does not guarantee protection.</p>
      <p>Recorded measurements and history that may merit clinical review:</p>
      ${reviewFactors.length
        ? `<ul>${reviewFactors.map((factor) => `<li class="patient-review-flag ${escapeHTML(factor.impact)}"><strong>${escapeHTML(factor.name)}</strong><span>${escapeHTML(factor.detail)}</span></li>`).join("")}</ul>`
        : "<p>No configured review prompts were triggered by the recorded values. This does not rule out heart disease.</p>"}
    </section>`;
  document.getElementById("profileBackdrop").classList.add("open");
  document.getElementById("profileBackdrop").setAttribute("aria-hidden", "false");
  loadConditionPrediction(patient);
}

async function loadConditionPrediction(patient) {
  const resultElement = document.getElementById("conditionPredictionResult");
  if (!resultElement) return;
  const requestId = ++conditionPredictionRequestId;
  const values = Object.fromEntries(conditionPredictionFields.map(({ key, apiField }) => [apiField, patient[key]]));
  const missing = conditionPredictionFields
    .filter(({ key }) => typeof patient[key] !== "number" || !Number.isFinite(patient[key]))
    .map(({ apiField }) => apiField);
  const renderReportComparison = (label) => {
    const normalizeLabel = (value) => String(value || "").replace(/[\s_-]+/g, "").toLowerCase();
    const reportRecords = patients.filter((record) => normalizeLabel(record.targetCondition) === normalizeLabel(label));
    const rows = conditionPredictionFields.map(({ key }) => {
      const marker = conditionMarkerFields.find((field) => field.key === key);
      const patientValue = patient[key];
      const reportMedian = medianForRecords(reportRecords, key);
      return `<div class="patient-report-row"><strong>${escapeHTML(marker.label)}</strong><span>${Number.isFinite(patientValue)
        ? `${new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(patientValue)} ${escapeHTML(marker.unit)}`
        : "Not recorded"}</span><span>${reportMedian
        ? `${new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(reportMedian.value)} ${escapeHTML(marker.unit)}`
        : "Not available"}</span></div>`;
    }).join("");
    return reportRecords.length
      ? `<h4>Patient values vs ${escapeHTML(label)} report medians</h4>
        <div class="patient-report-table">
          <div class="patient-report-row patient-report-heading"><strong>Measure</strong><strong>Patient record</strong><strong>Report median</strong></div>
          ${rows}
        </div>`
      : `<p>No report rows are available for the ${escapeHTML(label)} label.</p>`;
  };

  if (missing.length) {
    resultElement.innerHTML = `
      <h3>Dataset report comparison</h3>
      <p>Condition classification unavailable. Missing numeric measurements: ${missing.map(escapeHTML).join(", ")}.</p>
      ${patient.targetCondition
        ? `<p>Dataset-provided label: <strong>${escapeHTML(patient.targetCondition)}</strong>.</p>${renderReportComparison(patient.targetCondition)}`
        : ""}
      <small>This comparison uses dataset labels and report medians; it is not a diagnosis or heart-disease prediction.</small>`;
    return;
  }

  resultElement.innerHTML = "<h3>Dataset report comparison</h3><p>Comparing recorded measurements with the report...</p>";
  try {
    await ensureCsrfToken();
    const response = await apiRequest("/api/predict-condition", {
      method: "POST",
      body: JSON.stringify(values)
    });
    if (requestId !== conditionPredictionRequestId || resultElement.dataset.patientId !== patient.id) return;

    const predicted = String(response.prediction || "");
    const recorded = String(patient.targetCondition || "");
    const normalizeLabel = (label) => label.replace(/[\s_-]+/g, "").toLowerCase();
    const labelComparison = recorded
      ? normalizeLabel(predicted) === normalizeLabel(recorded)
        ? "Matches the dataset-provided label."
        : "Differs from the dataset-provided label."
      : "No dataset-provided label is recorded.";
    resultElement.innerHTML = `
      <h3>Dataset report comparison</h3>
      <p>Predicted dataset condition: <strong>${escapeHTML(predicted.replace(/_/g, " "))}</strong></p>
      <p>${escapeHTML(labelComparison)}${recorded ? ` Recorded label: <strong>${escapeHTML(recorded)}</strong>.` : ""}</p>
      ${renderReportComparison(predicted)}
      <small>Report medians are descriptive, not clinical reference ranges. The model predicts only the CSV's supplied condition label—not a medical diagnosis or heart-disease outcome.</small>`;
  } catch (error) {
    if (requestId !== conditionPredictionRequestId || resultElement.dataset.patientId !== patient.id) return;
    resultElement.innerHTML = `
      <h3>Dataset report comparison</h3>
      <p>Condition classification unavailable: ${escapeHTML(error.message)}</p>
      ${patient.targetCondition
        ? `<p>Dataset-provided label: <strong>${escapeHTML(patient.targetCondition)}</strong>.</p>${renderReportComparison(patient.targetCondition)}`
        : ""}
      <small>This report contains supplied dataset labels, not clinical diagnoses.</small>`;
  }
}

function formatModelMetric(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? `${(numeric * 100).toFixed(1)}%` : "Unavailable";
}

function formatModelCount(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? Math.round(numeric).toLocaleString() : "Unavailable";
}

function renderModelDiagnostics(metrics) {
  const crossValidation = metrics.cross_validation || {};
  const labels = Array.isArray(metrics.confusion_matrix_labels) ? metrics.confusion_matrix_labels : [];
  const matrix = Array.isArray(metrics.confusion_matrix) ? metrics.confusion_matrix : [];
  const perClass = metrics.per_class && typeof metrics.per_class === "object" ? metrics.per_class : {};
  const summary = [
    ["Training records", formatModelCount(metrics.train_rows)],
    ["Held-out records", formatModelCount(metrics.test_rows)],
    ["CV balanced accuracy", `${formatModelMetric(crossValidation.best_balanced_accuracy_mean)} ± ${formatModelMetric(crossValidation.best_balanced_accuracy_std)}`],
    ["Held-out balanced accuracy", formatModelMetric(metrics.balanced_accuracy)],
    ["Held-out macro F1", formatModelMetric(metrics.macro_f1)],
    ["Majority-label baseline", formatModelMetric(metrics.test_majority_class_baseline_accuracy)]
  ];
  const classRows = Object.entries(perClass).map(([label, scores]) => `
    <tr>
      <th scope="row">${escapeHTML(label.replace(/_/g, " "))}</th>
      <td>${formatModelMetric(scores.precision)}</td>
      <td>${formatModelMetric(scores.recall)}</td>
      <td>${formatModelMetric(scores.f1)}</td>
      <td>${formatModelCount(scores.support)}</td>
    </tr>`).join("");
  const matrixRows = labels.map((actualLabel, rowIndex) => `
    <tr>
      <th scope="row">${escapeHTML(actualLabel.replace(/_/g, " "))}</th>
      ${(Array.isArray(matrix[rowIndex]) ? matrix[rowIndex] : []).map((count) => `<td>${Number(count).toLocaleString()}</td>`).join("")}
    </tr>`).join("");
  const classCountSummary = Object.entries(metrics.class_counts || {})
    .map(([label, count]) => `${label.replace(/_/g, " ")}: ${formatModelCount(count)}`)
    .map(escapeHTML)
    .join(" · ");

  return `
    <p>${escapeHTML(metrics.task)}</p>
    <div class="profile-grid model-diagnostic-summary">
      ${summary.map(([label, value]) => `<div><span>${escapeHTML(label)}</span><strong>${escapeHTML(value)}</strong></div>`).join("")}
    </div>
    <p><strong>Model:</strong> ${escapeHTML(metrics.model || "Unavailable")} · scikit-learn ${escapeHTML(metrics.scikit_learn_version || "version unavailable")}</p>
    <p><strong>Validation:</strong> ${escapeHTML(metrics.validation_method || "Unavailable")}</p>
    <p><strong>Parameter search:</strong> ${escapeHTML(metrics.model_selection || "Unavailable")} · ${formatModelCount(crossValidation.search_iterations)} candidates · ${formatModelCount(crossValidation.folds)} folds · ${escapeHTML(JSON.stringify(metrics.best_parameters || {}))}</p>
    <p><strong>Label counts:</strong> ${classCountSummary || "Unavailable"}</p>
    <h4>Held-out results by dataset label</h4>
    <div class="model-diagnostics-table-wrap">
      <table class="model-diagnostics-table" aria-label="Held-out classification metrics by dataset label">
        <thead><tr><th scope="col">Dataset label</th><th scope="col">Precision</th><th scope="col">Recall</th><th scope="col">F1</th><th scope="col">Support</th></tr></thead>
        <tbody>${classRows}</tbody>
      </table>
    </div>
    <h4>Held-out confusion matrix</h4>
    <div class="model-diagnostics-table-wrap">
      <table class="model-diagnostics-table" aria-label="Confusion matrix; rows are actual labels and columns are predicted labels">
        <thead><tr><th scope="col">Actual \\ predicted</th>${labels.map((label) => `<th scope="col">${escapeHTML(label.replace(/_/g, " "))}</th>`).join("")}</tr></thead>
        <tbody>${matrixRows}</tbody>
      </table>
    </div>
    <p class="model-diagnostics-note">${escapeHTML(metrics.clinical_use || "")} ${escapeHTML(metrics.evaluation_limitations || "")} Patient-level confidence or risk percentages are not shown because this classifier is not calibrated for clinical risk.</p>
  `;
}

async function loadModelDiagnostics() {
  const status = document.getElementById("modelDiagnosticsStatus");
  const content = document.getElementById("modelDiagnosticsContent");
  status.textContent = "Loading model diagnostics...";
  try {
    const metrics = await apiRequest("/api/model-metrics");
    content.innerHTML = renderModelDiagnostics(metrics);
    status.textContent = "";
    return true;
  } catch (error) {
    content.textContent = "";
    status.textContent = `Model diagnostics could not be loaded: ${error.message}`;
    return false;
  }
}

function closeProfile() {
  document.getElementById("profileBackdrop").classList.remove("open");
  document.getElementById("profileBackdrop").setAttribute("aria-hidden", "true");
}

function navigateToPage(page) {
  const titles = {
    overview: "Heart Health Overview",
    patients: "Patient Records",
    riskAnalysis: "Patient Health Comparison",
    reports: "Reports",
    settings: "Dataset Settings"
  };
  const pageIds = {
    overview: "overviewPage",
    patients: "patientsPage",
    riskAnalysis: "riskAnalysisPage",
    reports: "reportsPage",
    settings: "settingsPage"
  };
  if (!pageIds[page]) return;
  if (!currentUser && page === "settings") return;
  if (page === "settings" && currentRole !== "doctor") return;
  document.querySelectorAll(".app-page").forEach((section) => {
    section.hidden = section.id !== pageIds[page] || (section.classList.contains("doctor-only") && currentRole !== "doctor");
  });
  document.getElementById("pageTitle").textContent = page === "overview" && currentRole === "patient"
    ? "My Heart Health"
    : titles[page];
  document.querySelectorAll(".nav-list .nav-item[data-page]").forEach((item) => {
    item.classList.toggle("active", item.dataset.page === page);
  });
  if (page === "patients") renderPatientDirectory();
  renderSummary();
}

function canonicalHeader(header) {
  return String(header || "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

const excelAliases = {
  name: ["name", "patientname", "fullname"],
  id: ["id", "patientid", "recordid", "mrn"],
  problem: ["problem", "chiefconcern", "concern", "reasonforvisit", "reportedproblem"],
  symptoms: ["symptoms", "reportedsymptoms"],
  onset: ["onset", "symptomonset"],
  conditions: ["conditions", "knownconditions", "medicalhistory"],
  country: ["country", "patientcountry", "countryofresidence"],
  region: ["region", "state", "stateregion", "stateorregion", "province", "district", "location", "residence"],
  dietPattern: ["diet", "dietpattern", "dietarypattern", "usualdiet", "eatingpattern", "usualeatingpattern"],
  fruitVegServings: ["fruitvegetableservings", "fruitandvegetableservings", "fruitandvegetableservingsperday", "fruitvegservings", "fruitvegservingsperday", "fruitvegetableintake"],
  sodiumFrequency: ["saltfrequency", "sodiumfrequency", "saltintakefrequency", "saltyfoodfrequency", "saltyhighsodiumfoodsfrequency", "saltyhighsodiumfoodfrequency", "highsodiumfrequency", "highsodiumfoodfrequency"],
  saturatedFatFrequency: ["saturatedfatfrequency", "saturatedfatintakefrequency", "highsaturatedfatfrequency", "highsaturatedfatfoodsfrequency", "highsaturatedfatfoodfrequency", "saturatedfatfoodfrequency"],
  sugaryDrinkFrequency: ["sugarydrinkfrequency", "sugarydrinksfrequency", "sugardrinkfrequency", "sugarybeveragefrequency", "sugardrinkintakefrequency"],
  familyHistoryDetails: ["familyhistorydetails", "familyhistorydescription", "familyhistoryrelative", "familyhistoryage", "relativehistory", "relativeandageatdiagnosis"],
  targetCondition: ["target", "targetvariable", "targetcondition", "targetvariablehealthcondition", "condition", "healthcondition", "healthconditionprediction", "disease", "diagnosis", "class", "label"],
  age: ["age", "ageyears"],
  sex: ["sex", "gender", "sexatbirth"],
  systolic: ["systolic", "systolicbp", "systolicbpmmhg", "sbp", "bloodpressure"],
  diastolic: ["diastolic", "diastolicbp", "diastolicbpmmhg", "dbp"],
  ldl: ["ldl", "ldlmgdl", "ldlcholesterol", "ldlcmgdl", "ldlcholesterolmgdl"],
  bmi: ["bmi", "bodymassindex"],
  hdl: ["hdl", "hdlmgdl", "hdlcholesterol", "hdlcmgdl", "hdlcholesterolmgdl"],
  hba1c: ["hba1c", "hba1cpercent", "glycatedhaemoglobin", "glycatedhemoglobin"],
  triglycerides: ["triglyceride", "triglycerides", "tg", "triglyceridesmgdl"],
  hemoglobin: ["hemoglobin", "hemoglobingdl", "haemoglobin", "haemoglobingdl", "hgb"],
  mcv: ["mcv", "mcvfl", "meancorpuscularvolume"],
  glucose: ["glucose", "bloodglucose", "bloodglucosemgdl", "fastingglucose", "fastingglucosemgdl"],
  smoker: ["smoker", "smoking", "currentsmoker", "tobaccouse"],
  family: ["family", "familyhistory", "familyhistoryofheartdisease", "familyhistoryofearlyheartdisease", "heartdiseasefamilyhistory", "earlyheartdiseasefamilyhistory"]
};

const recognizedExcelFields = [
  "age", "sex", "systolic", "diastolic", "ldl", "hdl", "hba1c", "triglycerides",
  "hemoglobin", "mcv", "glucose", "smoker", "family", "targetCondition", "problem",
  "symptoms", "country", "region", "dietPattern", "fruitVegServings", "sodiumFrequency",
  "saturatedFatFrequency", "sugaryDrinkFrequency", "familyHistoryDetails"
];

function hasRecognizedPatientColumns(headers) {
  return recognizedExcelFields.some((key) => excelAliases[key].some((alias) => headers.includes(alias)));
}

function parseNumeric(value) {
  if (!value) return null;
  const match = value.replace(/,/g, "").match(/[+-]?\d+(?:\.\d+)?/);
  if (!match) return null;
  const number = Number(match[0]);
  return Number.isFinite(number) ? number : null;
}

function parseBoolean(value) {
  if (!value) return null;
  const normalized = value.trim().toLowerCase();
  if (/^no(?: known)? family history\b/.test(normalized)) return 0;
  if (["yes", "y", "true", "1", "current", "smoker"].includes(normalized)) return 1;
  if (["no", "n", "false", "0", "never", "none"].includes(normalized)) return 0;
  return null;
}

function mapPatientRows(rows) {
  if (!rows.length) throw new Error("The selected worksheet is empty.");
  const headers = rows[0].map(canonicalHeader);
  const columns = {};
  Object.entries(excelAliases).forEach(([key, aliases]) => {
    columns[key] = headers.findIndex((header) => aliases.includes(header));
  });
  if (!hasRecognizedPatientColumns(headers)) {
    throw new Error("No recognized data columns found. Check the first row for biomarker names such as Blood Glucose, HbA1C, Systolic BP, LDL, or Health Condition.");
  }

  const imported = [];
  rows.slice(1).forEach((values, index) => {
    const read = (key) => {
      if (columns[key] < 0 || values[columns[key]] === undefined || values[columns[key]] === null) return "";
      return String(values[columns[key]]);
    };
    const id = read("id").trim() || `IMPORT-${Date.now()}-${String(index + 1).padStart(4, "0")}`;
    const name = read("name").trim() || `Record ${String(index + 1).padStart(3, "0")}`;
    const age = parseNumeric(read("age"));
    const glucose = parseNumeric(read("glucose"));
    const ldl = parseNumeric(read("ldl"));
    const hba1c = parseNumeric(read("hba1c"));
    const hdl = parseNumeric(read("hdl"));
    const triglycerides = parseNumeric(read("triglycerides"));
    const hemoglobin = parseNumeric(read("hemoglobin"));
    const mcv = parseNumeric(read("mcv"));
    const systolic = parseNumeric(read("systolic"));
    const diastolic = parseNumeric(read("diastolic"));
    const bmi = parseNumeric(read("bmi"));
    const targetCondition = read("targetCondition").trim();
    const problem = read("problem").trim();
    const symptoms = read("symptoms").split(/[;|]/).map((item) => item.trim()).filter(Boolean);
    const country = read("country").trim();
    const region = read("region").trim();
    const dietPattern = read("dietPattern").trim();
    const fruitVegServings = parseNumeric(read("fruitVegServings"));
    const sodiumFrequency = read("sodiumFrequency").trim();
    const saturatedFatFrequency = read("saturatedFatFrequency").trim();
    const sugaryDrinkFrequency = read("sugaryDrinkFrequency").trim();
    const familyValue = read("family").trim();
    const parsedFamily = parseBoolean(familyValue);
    const family = parsedFamily === null && familyValue && !/^(unknown|not known|prefer not|no family history|n\/a)$/i.test(familyValue)
      ? 1
      : parsedFamily;
    const familyHistoryDetails = read("familyHistoryDetails").trim() ||
      (family === 1 && parsedFamily === null ? familyValue : "");
    if (![age, glucose, ldl, hba1c, hdl, triglycerides, hemoglobin, mcv, systolic, diastolic, bmi].some(Number.isFinite) &&
      !targetCondition && !problem && !symptoms.length && !country && !region && !dietPattern &&
      !Number.isFinite(fruitVegServings) && !sodiumFrequency && !saturatedFatFrequency &&
      !sugaryDrinkFrequency && !familyHistoryDetails && family === null) return;
    imported.push({
      id,
      name,
      initials: name.startsWith("Record ") ? "R" : name.split(/\s+/).slice(0, 2).map((part) => part[0]).join("").toUpperCase(),
      problem,
      symptoms,
      onset: read("onset").trim(),
      conditions: read("conditions").split(/[;|]/).map((item) => item.trim()).filter(Boolean),
      country: country || null,
      region: region || null,
      dietPattern: dietPattern || null,
      fruitVegServings,
      sodiumFrequency: sodiumFrequency || null,
      saturatedFatFrequency: saturatedFatFrequency || null,
      sugaryDrinkFrequency: sugaryDrinkFrequency || null,
      familyHistoryDetails: familyHistoryDetails || null,
      targetCondition: targetCondition || null,
      age,
      sex: read("sex").trim() || null,
      systolic,
      diastolic,
      ldl,
      hdl,
      hba1c,
      triglycerides,
      hemoglobin,
      mcv,
      bmi,
      glucose,
      smoker: parseBoolean(read("smoker")),
      family
    });
  });
  if (!imported.length) throw new Error("No data rows with recognized biomarker values or condition labels were found.");
  return imported;
}

function mapExcelPatients(arrayBuffer) {
  if (typeof XLSX === "undefined") throw new Error("Excel support did not load. Check your internet connection and reload the page.");
  const workbook = XLSX.read(arrayBuffer, { type: "array", cellDates: false });
  const firstSheetName = workbook.SheetNames[0];
  if (!firstSheetName) throw new Error("The workbook has no worksheets.");
  const rows = XLSX.utils.sheet_to_json(workbook.Sheets[firstSheetName], { header: 1, raw: false, defval: "" });
  return mapPatientRows(rows);
}

function downloadExcelTemplate() {
  if (typeof XLSX === "undefined") {
    document.getElementById("importStatus").textContent = "Excel tools are unavailable. Check your internet connection and reload the page.";
    return;
  }
  const headers = [
    "Patient ID", "Name", "Age", "Sex", "Blood Glucose", "HbA1C", "Systolic BP", "Diastolic BP",
    "LDL", "HDL", "Triglycerides", "Haemoglobin", "MCV", "Target Variable (Health Condition)",
    "Problem", "Symptoms", "Conditions", "Country", "State / Region", "Family History of Early Heart Disease",
    "Family History Details", "Usual Eating Pattern", "Fruit and Vegetable Servings per Day",
    "Salty / High-Sodium Foods Frequency", "High Saturated-Fat Foods Frequency", "Sugary Drinks Frequency"
  ];
  const worksheet = XLSX.utils.aoa_to_sheet([headers]);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, "Patient Data");
  XLSX.writeFile(workbook, "vital-ai-excel-template.xlsx");
  document.getElementById("importStatus").textContent = "Downloaded an Excel template with the supported columns.";
}

function exportPatientsExcel() {
  if (typeof XLSX === "undefined") {
    document.getElementById("importStatus").textContent = "Excel tools are unavailable. Check your internet connection and reload the page.";
    return;
  }
  const headers = ["id", "name", "problem", "symptoms", "onset", "conditions", "country", "region", "family_history", "family_history_details", "diet_pattern", "fruit_vegetable_servings_per_day", "sodium_frequency", "saturated_fat_frequency", "sugary_drink_frequency", "dataset_label", "age", "sex", "systolic_bp", "diastolic_bp", "ldl", "hdl", "triglycerides", "fasting_glucose", "hba1c", "hemoglobin", "mcv", "bmi", "smoker", "review_flags"];
  const records = patients.map((patient) => [
    patient.id, patient.name, patient.problem, (patient.symptoms || []).join("; "), patient.onset, (patient.conditions || []).join("; "),
    patient.country, patient.region, patient.family, patient.familyHistoryDetails, patient.dietPattern, patient.fruitVegServings,
    patient.sodiumFrequency, patient.saturatedFatFrequency, patient.sugaryDrinkFrequency, patient.targetCondition, patient.age, patient.sex, patient.systolic, patient.diastolic,
    patient.ldl, patient.hdl, patient.triglycerides, patient.glucose, patient.hba1c, patient.hemoglobin, patient.mcv, patient.bmi, patient.smoker,
    analyzePatient(patient).map((factor) => factor.name).join("; ")
  ]);
  const worksheet = XLSX.utils.aoa_to_sheet([headers, ...records]);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, "Patient Review");
  XLSX.writeFile(workbook, "vital-ai-patient-review.xlsx");
}

function openModal() {
  document.getElementById("patientSaveStatus").textContent = "This check-in will be saved to the configured MySQL database.";
  document.getElementById("modalBackdrop").classList.add("open");
  document.getElementById("modalBackdrop").setAttribute("aria-hidden", "false");
  document.querySelector("[name=name]").focus();
}

function closeModal() {
  document.getElementById("modalBackdrop").classList.remove("open");
  document.getElementById("modalBackdrop").setAttribute("aria-hidden", "true");
}

function showToast(message) {
  const toast = document.getElementById("toast");
  toast.textContent = message;
  toast.classList.add("show");
  window.setTimeout(() => toast.classList.remove("show"), 2800);
}

function openAgent(patientName) {
  const panel = document.getElementById("agentPanel");
  panel.classList.add("open");
  panel.setAttribute("aria-hidden", "false");
  setAgentContext(patientName || null);
  const messages = document.getElementById("agentMessages");
  if (messages.children.length === 1) messages.scrollTop = 0;
  document.getElementById("agentInput").focus();
}

function closeAgent() {
  document.getElementById("agentPanel").classList.remove("open");
  document.getElementById("agentPanel").setAttribute("aria-hidden", "true");
}

function showRegistrationPrompt(patientName = "") {
  const backdrop = document.getElementById("registrationBackdrop");
  const patientNameElement = document.getElementById("registrationPatientName");
  const summary = document.getElementById("registrationSummary");
  const title = document.getElementById("registrationTitle");
  patientNameElement.textContent = patientName || "Yeh patient";
  title.textContent = currentRole === "patient" ? "Record linked nahi mila" : "Patient record nahi mila";
  summary.textContent = currentRole === "patient"
    ? "ka record aapke account se linked nahi hai. Privacy ke liye main doosre patients ka data nahi dikha sakti."
    : currentRole === "doctor"
      ? "ka record aapke authorized dataset mein nahi mila."
      : "is public view mein available nahi hai.";
  backdrop.classList.add("open");
  backdrop.setAttribute("aria-hidden", "false");
  document.getElementById("dismissRegistrationBtn").focus();
}

function closeRegistrationPrompt() {
  const backdrop = document.getElementById("registrationBackdrop");
  backdrop.classList.remove("open");
  backdrop.setAttribute("aria-hidden", "true");
  if (document.getElementById("agentPanel").classList.contains("open")) {
    document.getElementById("agentInput").focus();
  }
}

function selectedAssistantReplyLanguage() {
  return document.getElementById("assistantLanguage").value;
}

function localizedAgentReply(autoReply, englishReply, hindiReply) {
  const language = selectedAssistantReplyLanguage();
  if (language === "en") return englishReply;
  if (language === "hi") return hindiReply;
  return autoReply;
}

function patientNotFoundReply(patientName) {
  const language = selectedAssistantReplyLanguage();
  const name = patientName
    ? escapeHTML(patientName)
    : language === "en" ? "This patient" : language === "hi" ? "यह मरीज" : "Yeh patient";
  if (currentRole === "patient") {
    return localizedAgentReply(
      `${name} ka record aapke account se linked nahi mila. Privacy ke liye main doosre patients ka data nahi dikha sakti.`,
      `We couldn't find a record for ${name} linked to your account. For privacy, I can't show other patients' data.`,
      `आपके खाते से जुड़ा ${name} का रिकॉर्ड नहीं मिला। गोपनीयता के कारण, मैं दूसरे मरीजों का डेटा नहीं दिखा सकती।`
    );
  }
  if (currentRole === "doctor") {
    return localizedAgentReply(
      `${name} ka record aapke authorized dataset mein nahi mila.`,
      `We couldn't find a record for ${name} in your authorized dataset.`,
      `आपके अधिकृत डेटासेट में ${name} का रिकॉर्ड नहीं मिला।`
    );
  }
  return localizedAgentReply(
    `${name} ka record public view mein available nahi hai.`,
    `A record for ${name} isn't available in the public view.`,
    `सार्वजनिक दृश्य में ${name} का रिकॉर्ड उपलब्ध नहीं है।`
  );
}

function showRegistrationCode(code, patientId, patientName) {
  document.getElementById("inviteCodeDescription").textContent =
    `Code for ${patientName} (patient ID ${patientId}). Share it through an approved clinic channel. It expires in seven days and can only be used once.`;
  document.getElementById("inviteCodeValue").textContent = code;
  document.getElementById("inviteCodeStatus").textContent = "The code will not be shown again after you close this window.";
  document.getElementById("inviteCodeBackdrop").classList.add("open");
  document.getElementById("inviteCodeBackdrop").setAttribute("aria-hidden", "false");
  document.getElementById("inviteCodeValue").focus();
}

function closeRegistrationCode() {
  const backdrop = document.getElementById("inviteCodeBackdrop");
  backdrop.classList.remove("open");
  backdrop.setAttribute("aria-hidden", "true");
  document.getElementById("inviteCodeValue").textContent = "";
  document.getElementById("inviteCodeStatus").textContent = "";
}

function setAgentContext(patientName) {
  const patient = patients.find((item) => item.name === patientName);
  selectedPatient = patient || null;
  const context = document.getElementById("agentContext");
  if (patient) {
    context.innerHTML = `<span>Patient ka context</span><strong>${escapeHTML(patient.name)} · ${analyzePatient(patient).length} review flags</strong>`;
  } else {
    const multipleFlags = patients.filter((item) => analyzePatient(item).length >= 3).length;
    context.innerHTML = `<span>Workspace ka context</span><strong>${patients.length} records · ${multipleFlags} mein multiple flags</strong>`;
  }
}

function speakAgentText(text) {
  const speechText = text.replace(/\s*\n+\s*/g, ". ").replace(/[ \t]+/g, " ").trim();
  if (!spokenRepliesEnabled || !window.speechSynthesis || !window.SpeechSynthesisUtterance || !speechText) return;
  refreshAssistantVoice();
  const voice = selectedAssistantVoice(speechText);
  if (!voice) {
    document.getElementById("voiceFeedback").textContent = localizedAgentReply(
      "Is browser mein selected language ki voice nahi mili. Device settings mein us language ki text-to-speech voice enable karein.",
      "No voice for the selected language was found in this browser. Enable a text-to-speech voice for that language in your device settings.",
      "इस ब्राउज़र में चुनी गई भाषा की आवाज़ नहीं मिली। डिवाइस सेटिंग में उस भाषा की टेक्स्ट-टू-स्पीच आवाज़ चालू करें।"
    );
    return;
  }
  const speechChunks = splitAgentSpeech(speechText);
  const requestId = ++speechRequestId;
  window.speechSynthesis.cancel();
  const speakChunk = (index) => {
    if (requestId !== speechRequestId || !spokenRepliesEnabled || index >= speechChunks.length) return;
    const chunk = speechChunks[index];
    const delivery = agentSpeechDelivery(chunk);
    const utterance = new window.SpeechSynthesisUtterance(chunk);
    utterance.voice = voice;
    utterance.lang = voice.lang || (assistantSpeechOutputLanguage(speechText) === "en" ? "en-US" : "hi-IN");
    utterance.rate = delivery.rate;
    utterance.pitch = delivery.pitch;
    utterance.onend = () => {
      if (requestId === speechRequestId && index + 1 < speechChunks.length) {
        window.setTimeout(() => speakChunk(index + 1), delivery.pause);
      }
    };
    utterance.onerror = (event) => {
      if (requestId === speechRequestId && !["canceled", "interrupted"].includes(event.error)) {
        document.getElementById("voiceFeedback").textContent = localizedAgentReply(
          "Voice reply poori nahi ho paayi. Dobara koshish karein.",
          "The voice reply could not be completed. Please try again.",
          "आवाज़ में जवाब पूरा नहीं हो पाया। कृपया फिर कोशिश करें।"
        );
      }
    };
    window.speechSynthesis.speak(utterance);
  };
  speakChunk(0);
}

function agentSpeechDelivery(text) {
  const normalized = text.toLocaleLowerCase();
  const ending = text.trimEnd().slice(-1);
  const isUrgent = /\b(?:emergency|urgent|severe|chest pain|shortness of breath|call emergency services)\b|आपात|तुरंत|सीने में दर्द|सांस लेने में|साँस लेने में/i.test(normalized);
  const isEmpathetic = /\b(?:i'm sorry|i am sorry|i understand|that sounds|thank you for sharing|i'm here)\b|मुझे खेद|मैं समझ|आपकी चिंता|चिंता|घबर|परेशान|धन्यवाद/i.test(normalized);
  const isGreeting = /^(?:hello|hi|namaste|good morning|good evening|नमस्ते|नमस्कार|शुक्रिया)/i.test(normalized);

  if (isUrgent) return { rate: 0.93, pitch: 1, pause: 460 };
  if (isEmpathetic) return { rate: 0.94, pitch: 1.04, pause: 380 };
  if (isGreeting) return { rate: 1.02, pitch: 1.13, pause: 320 };
  if (ending === "?" || ending === "؟") return { rate: 1, pitch: 1.14, pause: 360 };
  if (ending === "!" || ending === "！") return { rate: 1, pitch: 1.11, pause: 330 };
  return { rate: 0.98, pitch: 1.07, pause: 300 };
}

function splitAgentSpeech(text) {
  const language = assistantSpeechOutputLanguage(text) === "en" ? "en-US" : "hi-IN";
  const sentences = typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
    ? Array.from(new Intl.Segmenter(language, { granularity: "sentence" }).segment(text))
      .map((part) => part.segment.trim())
      .filter(Boolean)
    : text.match(/[^.!?।]+[.!?।]?/g)?.map((sentence) => sentence.trim()).filter(Boolean) || [text];
  const chunks = [];
  let chunkSentences = [];
  let chunkLength = 0;

  sentences.forEach((sentence) => {
    const nextLength = chunkLength + sentence.length + (chunkSentences.length ? 1 : 0);
    if (chunkSentences.length && (chunkSentences.length >= 3 || nextLength > 260)) {
      chunks.push(chunkSentences.join(" "));
      chunkSentences = [];
      chunkLength = 0;
    }
    chunkSentences.push(sentence);
    chunkLength += sentence.length + (chunkSentences.length > 1 ? 1 : 0);
  });
  if (chunkSentences.length) chunks.push(chunkSentences.join(" "));
  return chunks;
}

function stopAgentSpeech() {
  speechRequestId += 1;
  if (window.speechSynthesis) window.speechSynthesis.cancel();
}

function assistantSpeechOutputLanguage(text = "") {
  const selectedLanguage = document.getElementById("assistantLanguage").value;
  if (selectedLanguage !== "auto") return selectedLanguage;
  return /[\u0900-\u097f]/.test(text) ? "hi" : "en";
}

function assistantSpeechInputLanguage() {
  const selectedLanguage = document.getElementById("assistantLanguage").value;
  if (selectedLanguage === "en") return "en-US";
  if (selectedLanguage === "hi") return "hi-IN";
  return /^en(?:-|$)/i.test(navigator.language || "") ? "en-US" : "hi-IN";
}

function selectedAssistantVoice(text = "") {
  if (document.getElementById("assistantLanguage").value === "auto" && !text) {
    return preferredEnglishVoice || preferredHindiVoice;
  }
  const language = assistantSpeechOutputLanguage(text);
  return language === "en" ? preferredEnglishVoice : preferredHindiVoice;
}

function refreshAssistantVoice() {
  if (!window.speechSynthesis) return;
  const voices = window.speechSynthesis.getVoices();
  const isHindi = (voice) => /^hi(?:-|_)?in\b/i.test(voice.lang);
  const isIndianEnglish = (voice) => /^en(?:-|_)?in\b/i.test(voice.lang);
  const isEnglish = (voice) => /^en(?:-|_)/i.test(voice.lang);
  const feminineVoiceName = /female|woman|heera|kalpana|swara|veena|neerja|sangeeta|raveena|aditi|priya|meera|zira/i;
  const preferredVoice = (matchesLanguage) =>
    voices.find((voice) => matchesLanguage(voice) && feminineVoiceName.test(voice.name)) ||
    voices.find(matchesLanguage) ||
    null;
  preferredHindiVoice = preferredVoice(isHindi);
  preferredEnglishVoice =
    preferredVoice(isIndianEnglish) ||
    preferredVoice(isEnglish);
}

function agentSpeechText(element) {
  const content = element.cloneNode(true);
  content.querySelectorAll(".agent-engine-label").forEach((label) => label.remove());
  return content.innerText.replace(/\s*\n+\s*/g, ". ").replace(/[ \t]+/g, " ").trim();
}

function agentMarkupSpeechText(markup) {
  const content = document.createElement("div");
  content.innerHTML = markup;
  return agentSpeechText(content);
}

function addAgentMessage(text, role = "assistant", isHTML = false, speechText = "") {
  const messages = document.getElementById("agentMessages");
  const message = document.createElement("div");
  message.className = `agent-message ${role}`;
  if (role === "assistant") message.setAttribute("aria-label", "VITAL ka jawab");
  else message.setAttribute("aria-label", "Aapka message");
  const avatar = role === "assistant" ? "AI" : "JS";
  message.innerHTML = `<span class="message-avatar">${avatar}</span><div></div>`;
  const body = message.querySelector("div");
  const paragraph = document.createElement("p");
  if (isHTML) paragraph.innerHTML = text;
  else paragraph.textContent = text;
  paragraph.dataset.speechText = speechText || agentSpeechText(paragraph);
  body.appendChild(paragraph);
  messages.appendChild(message);
  messages.scrollTop = messages.scrollHeight;
  if (role === "assistant") speakAgentText(paragraph.dataset.speechText);
  return message;
}

function findMentionedPatients(query) {
  const words = query.toLowerCase().match(/[a-z0-9-]+/g) || [];
  const genericNameParts = new Set(["patient", "record"]);
  return patients.filter((patient) => {
    const nameParts = patient.name.toLowerCase().split(/\s+/)
      .filter((part) => part.length > 2 && !genericNameParts.has(part));
    return query.toLowerCase().includes(patient.name.toLowerCase()) ||
      words.includes(patient.id.toLowerCase()) ||
      nameParts.some((part) => words.includes(part));
  });
}

function shouldUseLocalRuleEngine(query) {
  return Boolean(selectedPatient) ||
    findMentionedPatients(query).length > 0 ||
    /\b(patient|record|profile|summary|missing|review flags?)\b/i.test(query) ||
    /(chest pain|chest discomfort|chest pressure|chest tightness|shortness of breath|trouble breathing|difficulty breathing|palpitations|fainting|dizziness|swelling|face or arm weakness|one-sided weakness|speech trouble|sudden confusion|stroke signs|heart attack|seene mein dard|seene ka dard|seene par dabav|saans lene mein takleef|saans nahi aa|behosh|bolne mein dikkat|chehre ya haath mein kamzori|सीने में दर्द|छाती में दर्द|सीने पर दबाव|सांस लेने में तकलीफ|सांस फूलना|बेहोशी|हार्ट अटैक|स्ट्रोक के संकेत)/i.test(query) ||
    /(medicine|medication|dosage|dose|prescription|dawa|goli|tablet|pill|दवा|गोली|start taking|stop taking|diagnos|do i have|am i having|will i|am i likely|probability|risk score|chance|kya mujhe)/i.test(query) ||
    /\b(?:should|can|may)\s+i\s+(?:start|stop|take|change|increase|reduce)\b|\bis it safe to\s+(?:start|stop|take)\b/i.test(query) ||
    /\b(my|personal|mera|meri|mere)\b.{0,35}\b(risk|chance|probability)\b/i.test(query) ||
    /(?:मेरा|मेरी|मेरे|मुझे|मैं).{0,35}(?:जोखिम|संभावना|रिस्क)/i.test(query) ||
    /\b(?:my|i have|i've|i am|i'm|mera|meri|mere)\b.{0,80}\b(?:symptoms?|blood pressure|bp|ldl|hdl|cholesterol|triglycerides|glucose|hba1c|a1c|bmi)\b|\b(?:blood pressure|bp|ldl|hdl|cholesterol|triglycerides|glucose|hba1c|a1c|bmi)\b.{0,80}\b(?:my|i have|i've|i am|i'm|mera|meri|mere)\b/i.test(query) ||
    /(?:मेरा|मेरी|मेरे|मुझे|मैं).{0,80}(?:symptoms?|blood pressure|bp|ldl|hdl|cholesterol|triglycerides|glucose|hba1c|a1c|bmi|लक्षण|ब्लड प्रेशर|एलडीएल|एचडीएल|कोलेस्ट्रॉल|ट्राइग्लिसराइड|ग्लूकोज़|शुगर|एचबीए1सी|बीएमआई)/i.test(query) ||
    /(when|how|kab|kaise).*(urgent|emergency|medical help|doctor|hospital|madad)|urgent help|emergency help|kab doctor/i.test(query);
}

const hinglishFlagLabels = {
  "Older age": "Umar 65 saal ya usse zyada",
  "Blood pressure reading needs review": "Blood pressure doctor se review karayein",
  "Elevated blood pressure reading": "Blood pressure badha hua hai",
  "Markedly elevated LDL-C": "LDL-C kaafi zyada hai",
  "Elevated LDL-C": "LDL-C badha hua hai",
  "Low HDL-C": "HDL-C kam hai",
  "Very high triglycerides": "Triglycerides bahut zyada hain",
  "Elevated triglycerides": "Triglycerides badhe hue hain",
  "HbA1c needs clinical review": "HbA1c ko doctor se review karayein",
  "BMI in obesity range": "BMI obesity range mein hai",
  "High fasting glucose": "Fasting glucose zyada hai",
  "Current tobacco use": "Abhi tobacco use report hua hai",
  "Family history": "Family history review karein",
  "Previously diagnosed heart disease": "Pehle se heart disease diagnosis report hua hai",
  "Previously diagnosed diabetes": "Pehle se diabetes diagnosis report hua hai",
  "Previously diagnosed kidney disease": "Pehle se kidney disease diagnosis report hua hai",
  "Previously diagnosed high blood pressure": "Pehle se high blood pressure diagnosis report hua hai"
};

function hinglishFlagName(name) {
  return hinglishFlagLabels[name] || name;
}

const hindiFlagLabels = {
  "Older age": "आयु 65 वर्ष या उससे अधिक",
  "Blood pressure reading needs review": "रक्तचाप की चिकित्सकीय समीक्षा आवश्यक है",
  "Elevated blood pressure reading": "रक्तचाप बढ़ा हुआ है",
  "Markedly elevated LDL-C": "LDL-C काफ़ी बढ़ा हुआ है",
  "Elevated LDL-C": "LDL-C बढ़ा हुआ है",
  "Low HDL-C": "HDL-C कम है",
  "Very high triglycerides": "ट्राइग्लिसराइड बहुत अधिक हैं",
  "Elevated triglycerides": "ट्राइग्लिसराइड बढ़े हुए हैं",
  "HbA1c needs clinical review": "HbA1c की चिकित्सकीय समीक्षा आवश्यक है",
  "BMI in obesity range": "BMI मोटापे की श्रेणी में है",
  "High fasting glucose": "उपवास के समय ग्लूकोज़ बढ़ा हुआ है",
  "Current tobacco use": "वर्तमान तंबाकू उपयोग दर्ज है",
  "Family history": "पारिवारिक इतिहास की समीक्षा करें",
  "Previously diagnosed heart disease": "हृदय रोग का पूर्व निदान दर्ज है",
  "Previously diagnosed diabetes": "मधुमेह का पूर्व निदान दर्ज है",
  "Previously diagnosed kidney disease": "गुर्दे की बीमारी का पूर्व निदान दर्ज है",
  "Previously diagnosed high blood pressure": "उच्च रक्तचाप का पूर्व निदान दर्ज है"
};

function localizedFlagName(name) {
  const language = selectedAssistantReplyLanguage();
  if (language === "en") return name;
  if (language === "hi") return hindiFlagLabels[name] || name;
  return hinglishFlagName(name);
}

function localizedFlagDetail(detail) {
  if (selectedAssistantReplyLanguage() !== "hi") return detail;
  return {
    Reported: "दर्ज",
    "Self-reported; verify in clinical history": "स्वयं बताई गई जानकारी; चिकित्सकीय इतिहास में पुष्टि करें"
  }[detail] || detail;
}

function summarizeAgentPatient(patient) {
  const factors = analyzePatient(patient);
  const factorText = factors.length
    ? factors.slice(0, 4).map((factor) => `${escapeHTML(localizedFlagName(factor.name))} (${escapeHTML(localizedFlagDetail(factor.detail))})`).join("<br>")
    : localizedAgentReply(
      "Available information ke basis par koi configured review flag trigger nahi hua.",
      "No configured review flags were triggered by the available information.",
      "उपलब्ध जानकारी के आधार पर कोई निर्धारित समीक्षा संकेत नहीं मिला।"
    );
  const language = selectedAssistantReplyLanguage();
  const measurements = [
    Number.isFinite(patient.systolic) && Number.isFinite(patient.diastolic) && `${language === "hi" ? "रक्तचाप" : "Blood pressure"}: ${patient.systolic}/${patient.diastolic} mmHg`,
    Number.isFinite(patient.ldl) && `LDL-C: ${patient.ldl} mg/dL`,
    Number.isFinite(patient.hdl) && `HDL-C: ${patient.hdl} mg/dL`,
    Number.isFinite(patient.triglycerides) && `${language === "hi" ? "ट्राइग्लिसराइड" : "Triglycerides"}: ${patient.triglycerides} mg/dL`,
    Number.isFinite(patient.glucose) && `${language === "hi" ? "ग्लूकोज़" : "Glucose"}: ${patient.glucose} mg/dL`,
    Number.isFinite(patient.hba1c) && `HbA1c: ${patient.hba1c}%`
  ].filter(Boolean);
  const missingCount = missingFields(patient).length;
  const content = {
    auto: `<strong>${escapeHTML(patient.name)}</strong> · umar ${formatValue(patient.age)} saal · sex ${formatValue(patient.sex)}<br>` +
      `${measurements.length ? `<strong>Available measurements</strong><br>${measurements.map(escapeHTML).join("<br>")}<br>` : ""}` +
      `<strong>Review prompts</strong><br>${factorText}<br><br>` +
      `<strong>Data completeness</strong><br>${missingCount ? `${missingCount} tracked fields not recorded` : "No tracked fields missing"}<br><br>` +
      `Yeh sirf available fields par based hain. Missing values unknown hain, normal nahi maane jaate. Kya main kisi result ko samjhaun?`,
    en: `<strong>${escapeHTML(patient.name)}</strong> · age ${formatValue(patient.age)} years · sex ${formatValue(patient.sex)}<br>` +
      `${measurements.length ? `<strong>Available measurements</strong><br>${measurements.map(escapeHTML).join("<br>")}<br>` : ""}` +
      `<strong>Review prompts</strong><br>${factorText}<br><br>` +
      `<strong>Data completeness</strong><br>${missingCount ? `${missingCount} tracked fields not recorded` : "No tracked fields missing"}<br><br>` +
      `This summary uses only available fields. Missing values are unknown, not normal. Would you like me to explain a result?`,
    hi: `<strong>${escapeHTML(patient.name)}</strong> · आयु ${formatValue(patient.age)} वर्ष · लिंग ${formatValue(patient.sex)}<br>` +
      `${measurements.length ? `<strong>उपलब्ध माप</strong><br>${measurements.map(escapeHTML).join("<br>")}<br>` : ""}` +
      `<strong>समीक्षा संकेत</strong><br>${factorText}<br><br>` +
      `<strong>डेटा की पूर्णता</strong><br>${missingCount ? `${missingCount} दर्ज किए जाने वाले फ़ील्ड उपलब्ध नहीं हैं` : "समीक्षा किए गए सभी फ़ील्ड उपलब्ध हैं"}<br><br>` +
      `यह सारांश केवल उपलब्ध फ़ील्ड पर आधारित है। अनुपलब्ध मान अज्ञात हैं, सामान्य नहीं। क्या आप चाहेंगे कि मैं किसी परिणाम को समझाऊँ?`
  };
  return content[language] || content.auto;
}

function extractRequestedPatientName(query) {
  const patterns = [
    /(?:summarize|summary of|tell me about|profile (?:for|of)|patient named|record for|look up|find(?: patient)?)\s+(?:the\s+)?([a-z][a-z'-]+(?:\s+[a-z][a-z'-]+)?)/i,
    /([a-z][a-z'-]+(?:\s+[a-z][a-z'-]+)?)['’]s\s+(?:blood pressure|\bbp\b|\bldl\b|\bhdl\b|triglyceride|hba1c|\ba1c\b|glucose|blood sugar|\bbmi\b|record|review flags?)/i,
    /(?:blood pressure|\bbp\b|\bldl\b|\bhdl\b|triglyceride|hba1c|\ba1c\b|glucose|blood sugar|\bbmi\b)\s+(?:for|of)\s+([a-z][a-z'-]+(?:\s+[a-z][a-z'-]+)?)/i,
    /(?:patient|record)\s+(?:named|name is|naam(?: hai)?|ka naam)\s+([a-z][a-z'-]+(?:\s+[a-z][a-z'-]+)?)/i,
    /(?:patient|record)\s+([a-z][a-z'-]+(?:\s+[a-z][a-z'-]+)?)\s+(?:ka|ki|ke)\s+(?:bp|blood pressure|ldl|hdl|triglyceride|hba1c|a1c|glucose|sugar|record|data|details?|summary|report)\b/i,
    /([a-z][a-z'-]+(?:\s+[a-z][a-z'-]+)?)\s+(?:ka|ki|ke)\s+(?:bp|blood pressure|ldl|hdl|triglyceride|hba1c|a1c|glucose|sugar|record|data|details?|summary|report|review flags?)\b/i,
    /([a-z][a-z'-]+(?:\s+[a-z][a-z'-]+)?)\s+(?:ke baare mein|ke bare mein|ka summary|ki report|ke details)\b/i
  ];
  const excludedPhrases = new Set([
    "first patient", "first record", "pehle patient", "pehle record", "any patient", "a patient", "the patient",
    "all patients", "my patient", "heart disease", "heart failure", "heart attack",
    "coronary artery disease", "risk factors", "family history", "blood pressure",
    "diabetes", "hypertension", "anemia", "cholesterol", "troponin", "arrhythmia",
    "hba1c", "glucose", "diet", "location", "patient", "record", "heart", "bp",
    "kya", "ka", "ki", "ke", "first", "blood sugar", "heart health"
  ]);
  for (const pattern of patterns) {
    const candidate = query.match(pattern)?.[1]?.trim();
    if (candidate && !excludedPhrases.has(candidate.toLowerCase())) return candidate;
  }
  return "";
}

function generateAgentReply(query) {
  const normalized = query.toLowerCase().trim();
  const mentionedPatients = findMentionedPatients(query);
  const mentionedPatient = mentionedPatients.length === 1 ? mentionedPatients[0] : null;
  const ambiguousPatientReference = mentionedPatients.length > 1;
  const requestedPatientName = extractRequestedPatientName(query);
  const unmatchedPatientName = requestedPatientName &&
    !ambiguousPatientReference &&
    !patients.some((record) => record.name.toLowerCase() === requestedPatientName.toLowerCase()) &&
    !mentionedPatient ? requestedPatientName : "";
  if (mentionedPatient) {
    selectedPatient = mentionedPatient;
    setAgentContext(mentionedPatient.name);
  } else if (unmatchedPatientName) {
    selectedPatient = null;
    setAgentContext(null);
  }
  const patient = mentionedPatient || (unmatchedPatientName || ambiguousPatientReference ? null : selectedPatient);

  if (/(chest pain|chest discomfort|chest pressure|chest tightness|severe shortness of breath|trouble breathing|difficulty breathing|fainting|face or arm weakness|one-sided weakness|speech trouble|sudden confusion|seene mein dard|seene ka dard|seene par dabav|saans lene mein takleef|saans nahi aa|behosh|bolne mein dikkat|chehre ya haath mein kamzori|सीने में दर्द|छाती में दर्द|सीने पर दबाव|सांस लेने में तकलीफ|सांस फूलना|बेहोशी|चेहरे में कमजोरी|बांह में कमजोरी|बोलने में कठिनाई|अचानक भ्रम)/.test(normalized)) {
    return localizedAgentReply(
      `Agar yeh symptoms abhi ho rahe hain—chest pain/pressure, saans lene mein bahut takleef, behoshi, ya achanak ek taraf kamzori/confusion/bolne mein dikkat—turant apne local emergency number par call karein. Is chat ya report ka intezar na karein; main emergency assess nahi kar sakti.`,
      "If these symptoms are happening now—chest pain or pressure, severe trouble breathing, fainting, or sudden one-sided weakness, confusion, or trouble speaking—call your local emergency number now. Don't wait for this chat or a report; I can't assess emergencies.",
      "यदि ये लक्षण अभी हो रहे हैं—सीने में दर्द या दबाव, सांस लेने में गंभीर तकलीफ़, बेहोशी, या अचानक एक तरफ़ कमजोरी, भ्रम या बोलने में परेशानी—तो अभी अपने स्थानीय आपातकालीन नंबर पर कॉल करें। इस चैट या रिपोर्ट का इंतज़ार न करें; मैं आपात स्थिति का आकलन नहीं कर सकती।"
    );
  }
  if (/(when|how|kab|kaise).*(urgent|emergency|medical help|doctor|hospital|madad)|urgent help|emergency help|kab doctor/.test(normalized)) {
    return localizedAgentReply(
      `Emergency help abhi lein agar chest pain/pressure, severe breathing trouble, fainting, ya stroke ke signs (face/arm weakness, speech trouble, sudden confusion) hon. Naye, badhte, ya baar-baar aane wale symptoms ke liye clinician se promptly baat karein. Main urgency diagnose ya rule out nahi kar sakti.`,
      "Get emergency help now for chest pain or pressure, severe trouble breathing, fainting, or stroke signs such as face or arm weakness, trouble speaking, or sudden confusion. Contact a clinician promptly about new, worsening, or recurring symptoms. I can't diagnose or rule out an emergency.",
      "सीने में दर्द या दबाव, सांस लेने में गंभीर तकलीफ़, बेहोशी, या स्ट्रोक के संकेत—जैसे चेहरे या बांह में कमजोरी, बोलने में परेशानी या अचानक भ्रम—होने पर अभी आपातकालीन सहायता लें। नए, बढ़ते या बार-बार होने वाले लक्षणों के लिए जल्द किसी चिकित्सक से संपर्क करें। मैं आपात स्थिति का निदान या उसे खारिज नहीं कर सकती।"
    );
  }
  if (/^(hi|hello|hey|namaste|namaskar|good morning|good afternoon|good evening|नमस्ते|नमस्कार)[!.। ]*$/.test(normalized)) {
    return localizedAgentReply(
      `Namaste! Main aapke account ke records, biomarker values, review flags aur missing information samajhne mein help kar sakti hoon. Aap Hinglish mein pooch sakte hain.`,
      "Hello! I can help explain records in your account, biomarker values, review flags, and missing information. What would you like to know?",
      "नमस्ते! मैं आपके खाते के रिकॉर्ड, बायोमार्कर के मान, समीक्षा संकेत और अनुपलब्ध जानकारी समझने में मदद कर सकती हूँ। आप क्या जानना चाहेंगे?"
    );
  }
  if (/^(thanks|thank you|thx|got it|shukriya|dhanyavaad|theek hai|धन्यवाद|शुक्रिया)[!.। ]*$/.test(normalized)) {
    return localizedAgentReply(
      `Aapka welcome! Kisi result ko samajhna ho ya record ka summary chahiye ho, pooch lijiye.`,
      "You're welcome! Ask me if you'd like help understanding a result or summarizing a record.",
      "आपका स्वागत है! किसी परिणाम को समझना हो या रिकॉर्ड का सारांश चाहिए हो, तो पूछिए।"
    );
  }
  if (normalized.includes("help") || normalized.includes("madad") || normalized.includes("what can you do") || normalized.includes("how do i use") || normalized.includes("मदद") || normalized.includes("क्या कर सकती")) {
    return localizedAgentReply(
      `Main yeh kar sakti hoon:<br>• Authorized patient record ka summary, review prompts, aur missing information dikhana.<br>• Blood pressure, cholesterol, glucose aur HbA1c jaise terms ko aam zubaan mein samjhana.<br>• Clinician visit ke liye sawalon ki checklist banana.<br>• Batana ki kaunse symptoms mein emergency help leni chahiye.<br><br>Main diagnosis, personal risk probability, ya dawa/dose ki salah nahi deti.`,
      "I can help with:<br>• Summaries, review prompts, and missing information in authorized patient records.<br>• Plain-language explanations of terms such as blood pressure, cholesterol, glucose, and HbA1c.<br>• A checklist of questions to discuss at a clinician visit.<br>• General guidance on symptoms that need emergency help.<br><br>I don't diagnose, estimate personal risk, or recommend medicines or doses.",
      "मैं इन कामों में मदद कर सकती हूँ:<br>• अधिकृत मरीज रिकॉर्ड का सारांश, समीक्षा संकेत और अनुपलब्ध जानकारी दिखाना।<br>• रक्तचाप, कोलेस्ट्रॉल, ग्लूकोज़ और HbA1c जैसे शब्द सरल भाषा में समझाना।<br>• चिकित्सक से मुलाक़ात के लिए सवालों की सूची बनाना।<br>• किन लक्षणों में आपातकालीन सहायता लेनी चाहिए, यह बताना।<br><br>मैं निदान नहीं करती, व्यक्तिगत जोखिम का अनुमान नहीं लगाती और दवा या खुराक की सलाह नहीं देती।"
    );
  }
  if (ambiguousPatientReference) {
    return localizedAgentReply(
      `Is naam se ek se zyada records match ho rahe hain. Sahi record ke liye patient ka poora naam ya ID bhejein.`,
      "More than one record matches that name. Send the patient's full name or ID so I can identify the correct record.",
      "इस नाम से एक से अधिक रिकॉर्ड मिले हैं। सही रिकॉर्ड पहचानने के लिए मरीज का पूरा नाम या ID भेजें।"
    );
  }
  if (unmatchedPatientName) {
    showRegistrationPrompt(unmatchedPatientName);
    return patientNotFoundReply(unmatchedPatientName);
  }
  const asksForValue = /\b(value|reading|measurement|result|recorded|how much|what is|what's|show me|kya hai|batao|batayein|kitna|kitni|dikhao|dikhaiye)\b|क्या है|बताओ|बताइए|कितना|कितनी|दिखाओ|दिखाइए/.test(normalized);
  const asksAboutMetric = /blood pressure|\bbp\b|\bldl\b|\bhdl\b|cholesterol|triglyceride|hba1c|\ba1c\b|glucose|blood sugar|\bsugar\b|\bbmi\b|रक्तचाप|एलडीएल|एचडीएल|कोलेस्ट्रॉल|ट्राइग्लिसराइड|ग्लूकोज़|शुगर|बीएमआई|एचबीए1सी/.test(normalized);
  const asksForPatientData = /\b(record|data|details?|summary|report|profile|dikhao|dikhaiye|batao|batayein|kaisa|kaisi|kya hai)\b|रिकॉर्ड|डेटा|विवरण|सारांश|रिपोर्ट|प्रोफ़ाइल|दिखाओ|दिखाइए|बताओ|बताइए|क्या है/.test(normalized);
  if (asksForPatientData && !mentionedPatient && /\b(?:ka|ki|ke)\b/.test(normalized) && requestedPatientName) {
    showRegistrationPrompt(requestedPatientName);
    return patientNotFoundReply(requestedPatientName);
  }
  if (patient && asksForValue) {
    const measurements = [
      { pattern: /blood pressure|\bbp\b|रक्तचाप/, label: "blood pressure", getValue: (record) => Number.isFinite(record.systolic) && Number.isFinite(record.diastolic) ? `${record.systolic}/${record.diastolic} mmHg` : null },
      { pattern: /ldl|एलडीएल/, label: "LDL cholesterol", getValue: (record) => Number.isFinite(record.ldl) ? `${record.ldl} mg/dL` : null },
      { pattern: /\bhdl\b|एचडीएल/, label: "HDL cholesterol", getValue: (record) => Number.isFinite(record.hdl) ? `${record.hdl} mg/dL` : null },
      { pattern: /triglyceride|ट्राइग्लिसराइड/, label: "triglycerides", getValue: (record) => Number.isFinite(record.triglycerides) ? `${record.triglycerides} mg/dL` : null },
      { pattern: /hba1c|a1c|एचबीए1सी/, label: "HbA1c", getValue: (record) => Number.isFinite(record.hba1c) ? `${record.hba1c}%` : null },
      { pattern: /glucose|blood sugar|\bsugar\b|ग्लूकोज़|शुगर/, label: "blood glucose", getValue: (record) => Number.isFinite(record.glucose) ? `${record.glucose} mg/dL` : null },
      { pattern: /\bbmi\b|body mass index|बीएमआई/, label: "BMI", getValue: (record) => Number.isFinite(record.bmi) ? String(record.bmi) : null }
    ];
    const measurement = measurements.find((item) => item.pattern.test(normalized));
    if (measurement) {
      const value = measurement.getValue(patient);
      const name = escapeHTML(patient.name);
      const labelHindi = {
        "blood pressure": "रक्तचाप",
        "LDL cholesterol": "LDL कोलेस्ट्रॉल",
        "HDL cholesterol": "HDL कोलेस्ट्रॉल",
        triglycerides: "ट्राइग्लिसराइड",
        HbA1c: "HbA1c",
        "blood glucose": "रक्त ग्लूकोज़",
        BMI: "BMI"
      }[measurement.label];
      if (!value) {
        return localizedAgentReply(
          `${name} ke record mein ${measurement.label} ki value available nahi hai.`,
          `${name}'s record does not include a ${measurement.label} value.`,
          `${name} के रिकॉर्ड में ${labelHindi} का मान उपलब्ध नहीं है।`
        );
      }
      return localizedAgentReply(
        `${name} ka recorded ${measurement.label} <strong>${escapeHTML(value)}</strong> hai. Yeh dataset ki value hai, diagnosis nahi.`,
        `${name}'s recorded ${measurement.label} is <strong>${escapeHTML(value)}</strong>. This is a dataset value, not a diagnosis.`,
        `${name} का दर्ज ${labelHindi} मान <strong>${escapeHTML(value)}</strong> है। यह डेटासेट का मान है, निदान नहीं।`
      );
    }
  }
  if (/(which|who|top|most|kaun|kis|sabse|zyada|कौन|सबसे|किस)/.test(normalized) &&
    /(risk|flag|priorit|review|high|zyada|जोखिम|संकेत|समीक्षा|अधिक)/.test(normalized)) {
    const ranked = patients.map((record) => ({ record, flags: analyzePatient(record) }))
      .filter((item) => item.flags.length)
      .sort((a, b) => b.flags.length - a.flags.length)
      .slice(0, 5);
    if (!ranked.length) {
      return localizedAgentReply(
        `Available records mein koi configured review flag nahi mila. Yeh sirf available data aur rules par based hai; iska matlab yeh nahi ki risk bilkul nahi hai.`,
        "No configured review flags were found in the available records. This is based only on the available data and rules; it does not mean there is no risk.",
        "उपलब्ध रिकॉर्ड में कोई निर्धारित समीक्षा संकेत नहीं मिला। यह केवल उपलब्ध डेटा और नियमों पर आधारित है; इसका अर्थ यह नहीं है कि जोखिम बिल्कुल नहीं है।"
      );
    }
    return localizedAgentReply(
      `<strong>Sabse zyada review flags wale records</strong><br>${ranked.map(({ record, flags }, index) =>
        `${index + 1}. ${escapeHTML(record.name)} — ${flags.length} flags (${escapeHTML(localizedFlagName(flags[0].name))})`
      ).join("<br>")}<br><br>Yeh rule-based review list hai, disease prediction ya clinical triage nahi.`,
      `<strong>Records with the most review flags</strong><br>${ranked.map(({ record, flags }, index) =>
        `${index + 1}. ${escapeHTML(record.name)} — ${flags.length} flags (${escapeHTML(localizedFlagName(flags[0].name))})`
      ).join("<br>")}<br><br>This is a rule-based review list, not a disease prediction or clinical triage.`,
      `<strong>सबसे अधिक समीक्षा संकेत वाले रिकॉर्ड</strong><br>${ranked.map(({ record, flags }, index) =>
        `${index + 1}. ${escapeHTML(record.name)} — ${flags.length} संकेत (${escapeHTML(localizedFlagName(flags[0].name))})`
      ).join("<br>")}<br><br>यह नियमों पर आधारित समीक्षा सूची है, बीमारी का अनुमान या चिकित्सकीय प्राथमिकता-निर्धारण नहीं।`
    );
  }
  if (normalized.includes("missing") || normalized.includes("incomplete") || normalized.includes("what information") || normalized.includes("kaunsi detail") || normalized.includes("kya missing") || normalized.includes("अनुपलब्ध") || normalized.includes("गायब") || normalized.includes("कौन सी जानकारी") || normalized.includes("कौनसी जानकारी")) {
    if (!patient) return localizedAgentReply(
      `Kis patient ka record check karun? Unka poora naam ya patient ID likhein.`,
      "Which patient's record should I check? Send their full name or patient ID.",
      "मैं किस मरीज का रिकॉर्ड जाँचूँ? उनका पूरा नाम या मरीज ID भेजें।"
    );
    const labelSets = {
      auto: {
      age: "umar", sex: "sex", systolic: "systolic blood pressure", diastolic: "diastolic blood pressure",
      ldl: "LDL cholesterol", hdl: "HDL cholesterol", hba1c: "HbA1c", triglycerides: "triglycerides",
      hemoglobin: "hemoglobin", mcv: "MCV", bmi: "BMI", glucose: "blood glucose", smoker: "tobacco use", family: "family history"
      },
      en: {
        age: "age", sex: "sex", systolic: "systolic blood pressure", diastolic: "diastolic blood pressure",
        ldl: "LDL cholesterol", hdl: "HDL cholesterol", hba1c: "HbA1c", triglycerides: "triglycerides",
        hemoglobin: "hemoglobin", mcv: "MCV", bmi: "BMI", glucose: "blood glucose", smoker: "tobacco use", family: "family history"
      },
      hi: {
        age: "आयु", sex: "लिंग", systolic: "सिस्टोलिक रक्तचाप", diastolic: "डायस्टोलिक रक्तचाप",
        ldl: "LDL कोलेस्ट्रॉल", hdl: "HDL कोलेस्ट्रॉल", hba1c: "HbA1c", triglycerides: "ट्राइग्लिसराइड",
        hemoglobin: "हीमोग्लोबिन", mcv: "MCV", bmi: "BMI", glucose: "रक्त ग्लूकोज़", smoker: "तंबाकू उपयोग", family: "पारिवारिक इतिहास"
      }
    };
    const labels = labelSets[selectedAssistantReplyLanguage()] || labelSets.auto;
    const missing = missingFields(patient).map((field) => labels[field] || field);
    const name = escapeHTML(patient.name);
    return missing.length
      ? localizedAgentReply(
        `<strong>${name} ke missing fields</strong><br>${missing.map(escapeHTML).join(", ")}<br><br>Unknown values ko normal nahi maana jaata.`,
        `<strong>Missing fields for ${name}</strong><br>${missing.map(escapeHTML).join(", ")}<br><br>Unknown values should not be treated as normal.`,
        `<strong>${name} के अनुपलब्ध फ़ील्ड</strong><br>${missing.map(escapeHTML).join(", ")}<br><br>अज्ञात मानों को सामान्य नहीं मानना चाहिए।`
      )
      : localizedAgentReply(
        `${name} ke liye yahan check kiye gaye fields missing nahi dikh rahe. Baaki clinical history phir bhi review karein.`,
        `None of the fields checked here appear to be missing for ${name}. The rest of the clinical history should still be reviewed.`,
        `${name} के लिए यहाँ जाँचे गए कोई फ़ील्ड अनुपलब्ध नहीं दिखते। फिर भी बाकी चिकित्सकीय इतिहास की समीक्षा करें।`
      );
  }
  if (/(why|reason|kyon|kyun|kis liye|क्यों|कारण)/.test(normalized) && /(flag|review|mark|nishan|संकेत|समीक्षा)/.test(normalized)) {
    if (!patient) return localizedAgentReply(
      `Kis patient ka review flag samjhaun? Authorized record ke liye unka poora naam ya ID bhejein.`,
      "Which patient's review flag should I explain? Send their full name or ID from an authorized record.",
      "मैं किस मरीज के समीक्षा संकेत को समझाऊँ? अधिकृत रिकॉर्ड के लिए उनका पूरा नाम या ID भेजें।"
    );
    const factors = analyzePatient(patient);
    return factors.length
      ? localizedAgentReply(
        `<strong>${escapeHTML(patient.name)} ke review prompts</strong><br>${factors.map((factor) => `${escapeHTML(localizedFlagName(factor.name))}: ${escapeHTML(localizedFlagDetail(factor.detail))}`).join("<br>")}<br><br>Yeh app ke fixed review rules se nikle hain. Measurement, units aur date verify karke clinician se discuss karein; yeh diagnosis ya disease probability nahi.`,
        `<strong>Review prompts for ${escapeHTML(patient.name)}</strong><br>${factors.map((factor) => `${escapeHTML(localizedFlagName(factor.name))}: ${escapeHTML(localizedFlagDetail(factor.detail))}`).join("<br>")}<br><br>These come from the app's fixed review rules. Verify the measurements, units, and date with a clinician; these are not a diagnosis or disease probability.`,
        `<strong>${escapeHTML(patient.name)} के समीक्षा संकेत</strong><br>${factors.map((factor) => `${escapeHTML(localizedFlagName(factor.name))}: ${escapeHTML(localizedFlagDetail(factor.detail))}`).join("<br>")}<br><br>ये ऐप के निर्धारित समीक्षा नियमों से निकले हैं। माप, इकाइयों और तारीख की पुष्टि करके चिकित्सक से चर्चा करें; ये निदान या बीमारी की संभावना नहीं बताते।`
      )
      : localizedAgentReply(
        `${escapeHTML(patient.name)} ke available values se koi configured review prompt trigger nahi hua. Missing ya unmeasured factors phir bhi ho sakte hain; ise zero risk na samjhein.`,
        `The available values for ${escapeHTML(patient.name)} did not trigger a configured review prompt. Other factors may be missing or unmeasured; this does not mean zero risk.`,
        `${escapeHTML(patient.name)} के उपलब्ध मानों से कोई निर्धारित समीक्षा संकेत नहीं मिला। अन्य कारक अनुपलब्ध या मापे नहीं गए हो सकते हैं; इसे शून्य जोखिम न समझें।`
      );
  }
  if (/(what should i ask|questions? (to ask|for) (my )?(doctor|clinician)|ask my doctor|doctor se kya pooch|clinician se kya pooch|visit prep|appointment prep|next steps|डॉक्टर से क्या पूछें|चिकित्सक से क्या पूछें|मुलाक़ात की तैयारी)/.test(normalized)) {
    if (!patient) {
      return localizedAgentReply(
        `Clinician se pooch sakte hain: kaunse results repeat/confirm karne chahiye, symptoms ya medical history ka kya role hai, aur follow-up kab karna hai. Apni medicines ki list, symptoms ka onset/duration, aur recent reports saath le jaayein. Koi dawa khud se start, stop, ya change na karein.`,
        "Ask the clinician which results may need to be repeated or confirmed, how symptoms or medical history affect them, and when to follow up. Bring a medication list, notes on when symptoms began and how long they last, and recent reports. Don't start, stop, or change medicines on your own.",
        "चिकित्सक से पूछें कि किन परिणामों की दोबारा जाँच या पुष्टि चाहिए, लक्षणों या चिकित्सकीय इतिहास का क्या महत्व है, और फ़ॉलो-अप कब करना है। दवाओं की सूची, लक्षण कब शुरू हुए और कितनी देर रहते हैं इसकी जानकारी, और हाल की रिपोर्ट साथ ले जाएँ। अपनी ओर से कोई दवा शुरू, बंद या बदलें नहीं।"
      );
    }
    const factors = analyzePatient(patient);
    const gaps = missingFields(patient).map((field) => ({
      age: "age",
      sex: "sex",
      systolic: "systolic/diastolic BP",
      diastolic: "systolic/diastolic BP",
      ldl: "LDL-C",
      hdl: "HDL-C",
      hba1c: "HbA1c",
      triglycerides: "triglycerides",
      glucose: "blood glucose",
      smoker: "tobacco use",
      family: "family history"
    }[field] || field));
    const uniqueGaps = [...new Set(gaps)];
    const gapsHindi = uniqueGaps.map((gap) => ({
      "systolic/diastolic BP": "सिस्टोलिक/डायस्टोलिक रक्तचाप",
      "LDL-C": "LDL-C",
      "HDL-C": "HDL-C",
      HbA1c: "HbA1c",
      triglycerides: "ट्राइग्लिसराइड",
      "blood glucose": "रक्त ग्लूकोज़",
      "tobacco use": "तंबाकू उपयोग",
      "family history": "पारिवारिक इतिहास",
      age: "आयु",
      sex: "लिंग"
    }[gap] || gap));
    return localizedAgentReply(
      `<strong>${escapeHTML(patient.name)} ke clinician visit ke liye</strong><br>• Review prompts: ${factors.length ? factors.map((factor) => escapeHTML(localizedFlagName(factor.name))).join(", ") : "koi configured prompt trigger nahi hua"}<br>• Missing tracked information: ${uniqueGaps.length ? uniqueGaps.map(escapeHTML).join(", ") : "koi tracked field missing nahi dikh raha"}<br>• Report ki date, units, symptoms ka onset/duration, relevant history aur medicines note karein.<br>• Poochhein ki result repeat/confirm karna ya follow-up zaroori hai ya nahi.<br><br>Yeh appointment-prep checklist hai, diagnosis ya treatment plan nahi.`,
      `<strong>Clinician visit checklist for ${escapeHTML(patient.name)}</strong><br>• Review prompts: ${factors.length ? factors.map((factor) => escapeHTML(localizedFlagName(factor.name))).join(", ") : "No configured prompts were triggered"}<br>• Missing tracked information: ${uniqueGaps.length ? uniqueGaps.map(escapeHTML).join(", ") : "No tracked fields appear to be missing"}<br>• Note the report date, units, when symptoms began and how long they last, relevant history, and medicines.<br>• Ask whether any result should be repeated or confirmed and whether follow-up is needed.<br><br>This is an appointment-preparation checklist, not a diagnosis or treatment plan.`,
      `<strong>${escapeHTML(patient.name)} के चिकित्सक से मुलाक़ात की तैयारी</strong><br>• समीक्षा संकेत: ${factors.length ? factors.map((factor) => escapeHTML(localizedFlagName(factor.name))).join(", ") : "कोई निर्धारित संकेत नहीं मिला"}<br>• अनुपलब्ध दर्ज जानकारी: ${uniqueGaps.length ? gapsHindi.map(escapeHTML).join(", ") : "कोई दर्ज फ़ील्ड अनुपलब्ध नहीं दिखता"}<br>• रिपोर्ट की तारीख, इकाइयाँ, लक्षण कब शुरू हुए और कितनी देर रहते हैं, प्रासंगिक इतिहास और दवाएँ नोट करें।<br>• पूछें कि किसी परिणाम की दोबारा जाँच या पुष्टि और फ़ॉलो-अप की ज़रूरत है या नहीं।<br><br>यह मुलाक़ात की तैयारी की सूची है, निदान या उपचार योजना नहीं।`
    );
  }
  if (/(medicine|medication|dosage|dose|prescription|dawa|goli|tablet|pill|दवा|गोली)/.test(normalized)) {
    return localizedAgentReply(
      `Main dawa shuru, band, ya dose badalne ki salah nahi de sakti. Apne prescriber ya pharmacist se patient-specific advice lein; prescribed dawa ko bina unse baat kiye change na karein. Agar dawa ke baad severe reaction ya saans ki dikkat ho, emergency help lein.`,
      "I can't advise you to start, stop, or change a medicine or dose. Ask your prescriber or pharmacist for advice specific to you; don't change a prescribed medicine without speaking with them. Seek emergency help for a severe reaction or trouble breathing after taking a medicine.",
      "मैं दवा या उसकी खुराक शुरू करने, बंद करने या बदलने की सलाह नहीं दे सकती। अपनी स्थिति के अनुसार सलाह के लिए दवा लिखने वाले चिकित्सक या फ़ार्मासिस्ट से पूछें; उनसे बात किए बिना निर्धारित दवा न बदलें। दवा लेने के बाद गंभीर प्रतिक्रिया या सांस लेने में परेशानी हो तो आपातकालीन सहायता लें।"
    );
  }
  if (/(symptom|palpitation|racing heartbeat|swelling|dizziness|chakkar|dhadkan|sujan|लक्षण|धड़कन|चक्कर|सूजन)/.test(normalized)) {
    if (patient && /(recorded|reported|record mein|summary|show|dikha|bata)/.test(normalized)) {
      const symptoms = Array.isArray(patient.symptoms) ? patient.symptoms : [];
      return symptoms.length
        ? localizedAgentReply(
          `<strong>${escapeHTML(patient.name)} ke self-reported symptoms</strong><br>${symptoms.map(escapeHTML).join(", ")}<br><br>Yeh report ki hui information hai, cause ya diagnosis nahi. Naye ya badhte symptoms ke liye clinician se promptly baat karein.`,
          `<strong>Self-reported symptoms for ${escapeHTML(patient.name)}</strong><br>${symptoms.map(escapeHTML).join(", ")}<br><br>This is reported information, not a cause or diagnosis. Contact a clinician promptly about new or worsening symptoms.`,
          `<strong>${escapeHTML(patient.name)} द्वारा बताए गए लक्षण</strong><br>${symptoms.map(escapeHTML).join(", ")}<br><br>यह दर्ज की गई जानकारी है, कारण या निदान नहीं। नए या बढ़ते लक्षणों के लिए जल्द चिकित्सक से संपर्क करें।`
        )
        : localizedAgentReply(
          `${escapeHTML(patient.name)} ke record mein symptoms listed nahi hain. Iska matlab yeh nahi ki symptoms nahi hain; record update karein ya clinician ko seedha batayein.`,
          `No symptoms are listed in ${escapeHTML(patient.name)}'s record. That doesn't mean there are no symptoms; update the record or tell a clinician directly.`,
          `${escapeHTML(patient.name)} के रिकॉर्ड में कोई लक्षण दर्ज नहीं हैं। इसका अर्थ यह नहीं है कि लक्षण मौजूद नहीं हैं; रिकॉर्ड अपडेट करें या चिकित्सक को सीधे बताएँ।`
        );
    }
    return localizedAgentReply(
      `Palpitations, dizziness ya swelling ke kai causes ho sakte hain; chat se cause identify nahi hota. Note karein kab shuru hua, kitni der raha, kya trigger tha, aur saath mein kya symptoms the; clinician se baat karein, khaaskar agar naya ya badhta ho. Chest pain/pressure, severe breathing trouble, fainting, ya stroke signs hon to emergency help abhi lein.`,
      "Palpitations, dizziness, or swelling can have many causes; this chat can't identify the cause. Note when it started, how long it lasted, possible triggers, and any other symptoms, then speak with a clinician—especially if it is new or worsening. Get emergency help now for chest pain or pressure, severe trouble breathing, fainting, or stroke signs.",
      "धड़कन तेज़ होना, चक्कर आना या सूजन के कई कारण हो सकते हैं; इस चैट से कारण पता नहीं लगाया जा सकता। यह नोट करें कि लक्षण कब शुरू हुए, कितनी देर रहे, क्या कारण हो सकता था और साथ में कौन से लक्षण थे। खासकर नए या बढ़ते लक्षणों के लिए चिकित्सक से बात करें। सीने में दर्द या दबाव, सांस लेने में गंभीर तकलीफ़, बेहोशी या स्ट्रोक के संकेत हों तो अभी आपातकालीन सहायता लें।"
    );
  }
  if (normalized.includes("risk factor") || normalized.includes("compare") || normalized.includes("jokhim ke factor") || normalized.includes("जोखिम कारक")) {
    if (!patient) {
      return localizedAgentReply(
        `Common heart-health factors mein blood pressure, cholesterol, diabetes, tobacco use, umar, kidney disease aur family history shamil ho sakte hain. Patient ka naam ya ID denge to main authorized record ke review flags dikha sakti hoon. Main validated risk score calculate nahi karti.`,
        "Common heart-health factors can include blood pressure, cholesterol, diabetes, tobacco use, age, kidney disease, and family history. Share a patient's name or ID to see review flags from an authorized record. I don't calculate a validated risk score.",
        "हृदय स्वास्थ्य से जुड़े सामान्य कारकों में रक्तचाप, कोलेस्ट्रॉल, मधुमेह, तंबाकू उपयोग, आयु, गुर्दे की बीमारी और पारिवारिक इतिहास शामिल हो सकते हैं। अधिकृत रिकॉर्ड के समीक्षा संकेत देखने के लिए मरीज का नाम या ID दें। मैं प्रमाणित जोखिम स्कोर की गणना नहीं करती।"
      );
    }
    const factors = analyzePatient(patient);
    const factorText = factors.length
      ? factors.slice(0, 5).map((factor) => `${escapeHTML(localizedFlagName(factor.name))} (${escapeHTML(localizedFlagDetail(factor.detail))})`).join("<br>")
      : localizedAgentReply(
        "Available information se koi configured review flag trigger nahi hua.",
        "No configured review flags were triggered by the available information.",
        "उपलब्ध जानकारी के आधार पर कोई निर्धारित समीक्षा संकेत नहीं मिला।"
      );
    return localizedAgentReply(
      `<strong>${escapeHTML(patient.name)} ke review flags</strong><br>${factorText}<br><br>Measurements verify karke clinician se discuss karein. Yeh diagnosis ya validated heart-risk estimate nahi hai.`,
      `<strong>Review flags for ${escapeHTML(patient.name)}</strong><br>${factorText}<br><br>Verify the measurements and discuss them with a clinician. These are not a diagnosis or a validated heart-risk estimate.`,
      `<strong>${escapeHTML(patient.name)} के समीक्षा संकेत</strong><br>${factorText}<br><br>मापों की पुष्टि करें और चिकित्सक से चर्चा करें। ये निदान या प्रमाणित हृदय-जोखिम का अनुमान नहीं हैं।`
    );
  }
  if (normalized.includes("diet") || normalized.includes("khana") || normalized.includes("location") || normalized.includes("family history") || normalized.includes("parivaar ka itihaas") || normalized.includes("आहार") || normalized.includes("खान-पान") || normalized.includes("स्थान") || normalized.includes("पारिवारिक इतिहास")) {
    if (!patient) return localizedAgentReply(
      `Kis patient ka context check karun? Unka poora naam ya ID likhein.`,
      "Which patient's context should I check? Send their full name or ID.",
      "मैं किस मरीज का संदर्भ जाँचूँ? उनका पूरा नाम या ID भेजें।"
    );
    const language = selectedAssistantReplyLanguage();
    const location = [patient.region, patient.country].filter(Boolean).map(escapeHTML).join(", ") ||
      (language === "en" ? "Not provided" : language === "hi" ? "उपलब्ध नहीं" : "Nahi diya gaya");
    const labels = {
      auto: ["Khaane ka pattern", "Fruit aur vegetables", "Zyada namak wale foods", "Zyada saturated-fat foods", "Sugary drinks"],
      en: ["Diet pattern", "Fruit and vegetables", "High-sodium foods", "High saturated-fat foods", "Sugary drinks"],
      hi: ["आहार का प्रकार", "फल और सब्ज़ियाँ", "अधिक सोडियम वाले खाद्य पदार्थ", "अधिक संतृप्त वसा वाले खाद्य पदार्थ", "मीठे पेय"]
    }[language] || ["Khaane ka pattern", "Fruit aur vegetables", "Zyada namak wale foods", "Zyada saturated-fat foods", "Sugary drinks"];
    const diet = [
      patient.dietPattern && `${labels[0]}: ${escapeHTML(patient.dietPattern)}`,
      Number.isFinite(patient.fruitVegServings) && `${labels[1]}: ${patient.fruitVegServings} ${language === "hi" ? "सर्विंग प्रतिदिन" : "servings/day"}`,
      patient.sodiumFrequency && `${labels[2]}: ${escapeHTML(patient.sodiumFrequency)}`,
      patient.saturatedFatFrequency && `${labels[3]}: ${escapeHTML(patient.saturatedFatFrequency)}`,
      patient.sugaryDrinkFrequency && `${labels[4]}: ${escapeHTML(patient.sugaryDrinkFrequency)}`
    ].filter(Boolean);
    const family = patient.family === 1
      ? localizedAgentReply(
        `Reported family history: ${escapeHTML(patient.familyHistoryDetails || "Haan")}`,
        `Reported family history: ${escapeHTML(patient.familyHistoryDetails || "Yes")}`,
        `दर्ज पारिवारिक इतिहास: ${escapeHTML(patient.familyHistoryDetails || "हाँ")}`
      )
      : patient.family === 0
        ? localizedAgentReply("Reported family history: Nahi", "Reported family history: No", "दर्ज पारिवारिक इतिहास: नहीं")
        : localizedAgentReply("Family history: Pata nahi", "Family history: Unknown", "पारिवारिक इतिहास: अज्ञात");
    const notes = dietContext(patient);
    const emptyDiet = localizedAgentReply("Diet details nahi diye gaye.", "Diet details were not provided.", "आहार का विवरण उपलब्ध नहीं है।");
    const emptyNotes = localizedAgentReply(
      "Diet aur biomarker details se koi extra connection summary available nahi hai.",
      "No additional summary connecting diet and biomarker details is available.",
      "आहार और बायोमार्कर की जानकारी के बीच कोई अतिरिक्त संबंध-सारांश उपलब्ध नहीं है।"
    );
    const detailLabel = language === "en" ? "Family-history detail" : language === "hi" ? "पारिवारिक इतिहास का विवरण" : "Family-history detail";
    return localizedAgentReply(
      `<strong>${escapeHTML(patient.name)} ka context</strong><br>Location: ${location} (sirf context; review flags ko change nahi karta).<br>${family}${patient.familyHistoryDetails && patient.family !== 1 ? `<br>Family-history detail: ${escapeHTML(patient.familyHistoryDetails)}` : ""}<br>${diet.length ? diet.join("<br>") : emptyDiet}<br><br>${notes.length ? notes.map(escapeHTML).join("<br>") : emptyNotes}<br><br>Yeh self-reported context hai, diagnosis ya validated risk score nahi.`,
      `<strong>Context for ${escapeHTML(patient.name)}</strong><br>Location: ${location} (context only; it does not change review flags).<br>${family}${patient.familyHistoryDetails && patient.family !== 1 ? `<br>${detailLabel}: ${escapeHTML(patient.familyHistoryDetails)}` : ""}<br>${diet.length ? diet.join("<br>") : emptyDiet}<br><br>${notes.length ? notes.map(escapeHTML).join("<br>") : emptyNotes}<br><br>This is self-reported context, not a diagnosis or validated risk score.`,
      `<strong>${escapeHTML(patient.name)} का संदर्भ</strong><br>स्थान: ${location} (केवल संदर्भ; इससे समीक्षा संकेत नहीं बदलते)।<br>${family}${patient.familyHistoryDetails && patient.family !== 1 ? `<br>${detailLabel}: ${escapeHTML(patient.familyHistoryDetails)}` : ""}<br>${diet.length ? diet.join("<br>") : emptyDiet}<br><br>${notes.length ? notes.map(escapeHTML).join("<br>") : emptyNotes}<br><br>यह स्वयं बताई गई जानकारी है, निदान या प्रमाणित जोखिम स्कोर नहीं।`
    );
  }
  if (normalized.includes("summarize") || normalized.includes("summary") || normalized.includes("tell me about") || normalized.includes("batao") || normalized.includes("samjhao") || normalized.includes("ke baare mein") || normalized.includes("सारांश") || normalized.includes("बताइए") || mentionedPatient) {
    const firstRecordRequested = normalized.includes("first patient") || normalized.includes("first record") || normalized.includes("pehle patient");
    const target = patient || (firstRecordRequested ? patients[0] : null);
    if (!target) return localizedAgentReply(
      `Kis patient ka summary chahiye? Unka poora naam ya ID likhein.`,
      "Which patient's summary would you like? Send their full name or ID.",
      "आप किस मरीज का सारांश चाहते हैं? उनका पूरा नाम या ID भेजें।"
    );
    return summarizeAgentPatient(target);
  }
  if (normalized.includes("today") || normalized.includes("priorit") || normalized.includes("aaj") || normalized.includes("pehle kisko") || normalized.includes("review karna") || normalized.includes("आज") || normalized.includes("प्राथमिकता") || normalized.includes("समीक्षा")) {
    const priorities = patients.filter((record) => analyzePatient(record).length > 0)
      .sort((a, b) => analyzePatient(b).length - analyzePatient(a).length).slice(0, 5);
    if (!priorities.length) return localizedAgentReply(
      `Abhi available records mein configured review flags nahi hain. Yeh emergency triage ya zero-risk ka proof nahi hai.`,
      "No configured review flags are present in the available records. This is not emergency triage and does not prove zero risk.",
      "उपलब्ध रिकॉर्ड में कोई निर्धारित समीक्षा संकेत नहीं है। यह आपातकालीन प्राथमिकता-निर्धारण नहीं है और शून्य जोखिम का प्रमाण भी नहीं है।"
    );
    const listedPriorities = priorities.map((record) =>
      `${escapeHTML(record.name)} — ${escapeHTML(localizedFlagName(analyzePatient(record)[0].name))}`
    ).join("<br>");
    return localizedAgentReply(
      `<strong>Review ke liye records</strong><br>${listedPriorities}<br><br>Yeh data-review aid hai, clinical urgency ranking nahi.`,
      `<strong>Records for review</strong><br>${listedPriorities}<br><br>This is a data-review aid, not a ranking of clinical urgency.`,
      `<strong>समीक्षा के लिए रिकॉर्ड</strong><br>${listedPriorities}<br><br>यह डेटा की समीक्षा में मदद है, चिकित्सकीय तात्कालिकता की क्रम-सूची नहीं।`
    );
  }
  if (normalized.includes("plan") || normalized.includes("checklist") || normalized.includes("draft") || normalized.includes("yojana") || normalized.includes("check list") || normalized.includes("सूची") || normalized.includes("योजना")) {
    const target = patient || patients[0];
    if (!target) return localizedAgentReply(
      `Abhi is account ke liye patient records available nahi hain. Authorized doctor account se dataset load karein, phir main review checklist bana sakti hoon.`,
      "No patient records are available in this account. Load the dataset from an authorized clinician account, then I can prepare a review checklist.",
      "इस खाते में अभी मरीजों के रिकॉर्ड उपलब्ध नहीं हैं। अधिकृत चिकित्सक खाते से डेटासेट लोड करें; फिर मैं समीक्षा सूची बना सकती हूँ।"
    );
    const factors = analyzePatient(target);
    const priority = factors.slice(0, 3).map((factor) => escapeHTML(localizedFlagName(factor.name))).join(", ");
    const defaultPriority = localizedAgentReply(
      "available preventive-health information",
      "available preventive-health information",
      "उपलब्ध निवारक स्वास्थ्य जानकारी"
    );
    const priorityText = priority || defaultPriority;
    return localizedAgentReply(
      `<strong>${escapeHTML(target.name)} ke liye draft review checklist</strong><br>1. Measurements confirm karke ${priorityText} review karein.<br>2. Relevant history, medicines, tobacco use aur missing fields check karein.<br>3. Symptoms aur clinical context ke saath results samjhein.<br>4. Responsible clinician ke saath follow-up decide karein.<br><br>Yeh clinician review ke liye draft hai, diagnosis ya treatment plan nahi.`,
      `<strong>Draft review checklist for ${escapeHTML(target.name)}</strong><br>1. Confirm the measurements and review ${priorityText}.<br>2. Check relevant history, medicines, tobacco use, and missing fields.<br>3. Consider results alongside symptoms and clinical context.<br>4. Plan follow-up with the responsible clinician.<br><br>This is a draft for clinician review, not a diagnosis or treatment plan.`,
      `<strong>${escapeHTML(target.name)} के लिए प्रारंभिक समीक्षा सूची</strong><br>1. मापों की पुष्टि करें और ${priorityText} की समीक्षा करें।<br>2. प्रासंगिक इतिहास, दवाओं, तंबाकू उपयोग और अनुपलब्ध फ़ील्ड की जाँच करें।<br>3. लक्षणों और चिकित्सकीय संदर्भ के साथ परिणामों को समझें।<br>4. ज़िम्मेदार चिकित्सक के साथ फ़ॉलो-अप तय करें।<br><br>यह चिकित्सक की समीक्षा के लिए प्रारंभिक सूची है, निदान या उपचार योजना नहीं।`
    );
  }
  if (normalized.includes("troponin") || normalized.includes("ट्रोपोनिन")) {
    return localizedAgentReply(
      `Troponin blood test heart muscle injury ka sanket de sakta hai. Clinician ise symptoms, ECG aur kabhi repeat tests ke saath interpret karte hain. Yeh future heart disease ka standalone test nahi hai. Naye ya severe symptoms hon to urgent medical help lein.`,
      "A troponin blood test can indicate heart-muscle injury. Clinicians interpret it alongside symptoms, an ECG, and sometimes repeat tests. It is not a stand-alone test for future heart disease. Seek urgent medical help for new or severe symptoms.",
      "ट्रोपोनिन रक्त जाँच हृदय की मांसपेशियों में चोट का संकेत दे सकती है। चिकित्सक इसे लक्षणों, ECG और कभी-कभी दोबारा की गई जाँचों के साथ समझते हैं। यह भविष्य में हृदय रोग का पता लगाने वाली अकेली जाँच नहीं है। नए या गंभीर लक्षणों पर तुरंत चिकित्सा सहायता लें।"
    );
  }
  if (normalized.includes("heart failure") || normalized.includes("हृदय विफलता")) {
    return localizedAgentReply(
      `Heart failure mein heart body ki zaroorat ke mutabik blood fill ya pump nahi kar pata. Saans phoolna, swelling aur thakaan ke kai causes ho sakte hain; clinician examination, blood tests ya echocardiogram jaise tests kar sakte hain.`,
      "In heart failure, the heart cannot fill with or pump blood as well as the body needs. Breathlessness, swelling, and fatigue can have many causes; a clinician may consider an examination, blood tests, or an echocardiogram.",
      "हृदय विफलता में हृदय शरीर की ज़रूरत के अनुसार रक्त नहीं भर पाता या पंप नहीं कर पाता। सांस फूलना, सूजन और थकान के कई कारण हो सकते हैं; चिकित्सक जाँच, रक्त परीक्षण या इकोकार्डियोग्राम जैसे परीक्षण कर सकते हैं।"
    );
  }
  if (normalized.includes("coronary") || normalized.includes("artery disease") || normalized.includes("कोरोनरी") || normalized.includes("धमनी रोग")) {
    return localizedAgentReply(
      `Coronary artery disease heart ko blood dene wali vessels ko affect karti hai. Blood pressure, cholesterol, diabetes, tobacco use, umar, kidney disease aur family history matter kar sakte hain. Diagnosis ke liye symptoms aur medical history clinician assess karte hain; spreadsheet se diagnosis nahi hota.`,
      "Coronary artery disease affects the blood vessels that supply the heart. Blood pressure, cholesterol, diabetes, tobacco use, age, kidney disease, and family history may be relevant. A clinician assesses symptoms and medical history to diagnose it; a spreadsheet cannot diagnose it.",
      "कोरोनरी धमनी रोग हृदय तक रक्त पहुँचाने वाली रक्त वाहिकाओं को प्रभावित करता है। रक्तचाप, कोलेस्ट्रॉल, मधुमेह, तंबाकू उपयोग, आयु, गुर्दे की बीमारी और पारिवारिक इतिहास प्रासंगिक हो सकते हैं। निदान के लिए चिकित्सक लक्षणों और चिकित्सा इतिहास का आकलन करते हैं; स्प्रेडशीट से निदान नहीं होता।"
    );
  }
  if (normalized.includes("arrhythmia") || normalized.includes("rhythm") || normalized.includes("अतालता") || normalized.includes("हृदय की लय")) {
    return localizedAgentReply(
      `Arrhythmia ka matlab heart rhythm ka abnormal hona hai. Palpitations, chakkar, behoshi aur saans phoolne ke alag causes ho sakte hain; clinician ECG ya rhythm monitor suggest kar sakte hain.`,
      "An arrhythmia is an abnormal heart rhythm. Palpitations, dizziness, fainting, and breathlessness can have different causes; a clinician may suggest an ECG or rhythm monitor.",
      "अतालता का अर्थ हृदय की धड़कन की लय असामान्य होना है। तेज़ धड़कन, चक्कर, बेहोशी और सांस फूलने के अलग-अलग कारण हो सकते हैं; चिकित्सक ECG या हृदय की लय की निगरानी का सुझाव दे सकते हैं।"
    );
  }
  if (normalized.includes("prevent") || normalized.includes("management") || normalized.includes("bachav") || normalized.includes("kaise control") || normalized.includes("रोकथाम") || normalized.includes("बचाव")) {
    return localizedAgentReply(
      `Clinician se blood pressure, cholesterol, diabetes care, tobacco chhodne, physical activity, khaane ke pattern, sleep aur prescribed treatment ke baare mein baat kar sakte hain. Sahi approach health history par depend karti hai; main dawa prescribe nahi karti.`,
      "You can discuss blood pressure, cholesterol, diabetes care, quitting tobacco, physical activity, eating patterns, sleep, and prescribed treatment with a clinician. The right approach depends on your health history; I don't prescribe medicines.",
      "आप चिकित्सक से रक्तचाप, कोलेस्ट्रॉल, मधुमेह की देखभाल, तंबाकू छोड़ने, शारीरिक गतिविधि, खान-पान, नींद और निर्धारित उपचार के बारे में बात कर सकते हैं। सही तरीका आपके स्वास्थ्य इतिहास पर निर्भर करता है; मैं दवा नहीं लिखती।"
    );
  }
  if ((normalized.includes("heart disease") || normalized.includes("heart attack") || normalized.includes("dil ki bimari") || normalized.includes("heart ki bimari") || normalized.includes("हृदय रोग") || normalized.includes("दिल की बीमारी") || normalized.includes("दिल का दौरा")) &&
    !/(risk|jokhim|probability|chance|जोखिम|संभावना)/.test(normalized)) {
    return localizedAgentReply(
      `Heart disease mein kai alag conditions aati hain. Symptoms, risk factors aur tests alag ho sakte hain; koi ek biomarker ya demographic profile diagnosis confirm nahi karta. Main kisi specific condition ya dataset ke review flags samjha sakti hoon.`,
      "Heart disease includes many different conditions. Symptoms, risk factors, and tests vary; no single biomarker or demographic profile confirms a diagnosis. I can explain a specific condition or review flags in the dataset.",
      "हृदय रोग में कई अलग-अलग स्थितियाँ शामिल हैं। लक्षण, जोखिम कारक और जाँचें अलग हो सकती हैं; कोई एक बायोमार्कर या जनसांख्यिकीय प्रोफ़ाइल निदान की पुष्टि नहीं करती। मैं किसी विशेष स्थिति या डेटासेट के समीक्षा संकेत समझा सकती हूँ।"
    );
  }
  if (normalized.includes("explain") || normalized.includes("what is") || normalized.includes("meaning") || normalized.includes("stands for") || normalized.includes("kya hota") || normalized.includes("matlab") || normalized.includes("samjhao") || normalized.includes("क्या है") || normalized.includes("क्या होता") || normalized.includes("मतलब")) {
    const definitions = [
      [
        /blood pressure|\bbp\b|रक्तचाप/,
        "Blood pressure arteries mein blood ka pressure hota hai, jo systolic/diastolic format mein likha jaata hai.",
        "Blood pressure is the force of blood against artery walls. It is written as systolic over diastolic pressure.",
        "रक्तचाप धमनियों की दीवारों पर रक्त का दबाव है। इसे सिस्टोलिक और डायस्टोलिक मानों के रूप में लिखा जाता है।"
      ],
      [
        /ldl/,
        "LDL cholesterol blood mein cholesterol ka ek type hai. Iska matlab overall health aur doosre risk factors ke context mein samjha jaata hai.",
        "LDL is a type of cholesterol in the blood. Its meaning depends on overall health and other risk factors.",
        "LDL रक्त में पाया जाने वाला एक प्रकार का कोलेस्ट्रॉल है। इसका अर्थ समग्र स्वास्थ्य और अन्य जोखिम कारकों के संदर्भ में समझा जाता है।"
      ],
      [
        /\bhdl\b/,
        "HDL cholesterol ka ek aur measure hai. Sirf ek HDL value se overall heart-health risk decide nahi hota.",
        "HDL is another cholesterol measure. A single HDL value does not determine overall heart-health risk.",
        "HDL कोलेस्ट्रॉल का एक अन्य माप है। केवल एक HDL मान से हृदय स्वास्थ्य का कुल जोखिम तय नहीं होता।"
      ],
      [
        /hba1c|a1c/,
        "HbA1c pichhle kuch mahino ke average blood glucose ka estimate deta hai. Clinician history aur relevant guidelines ke saath interpret karte hain.",
        "HbA1c estimates average blood glucose over the past few months. A clinician interprets it alongside medical history and relevant guidelines.",
        "HbA1c पिछले कुछ महीनों के औसत रक्त ग्लूकोज़ का अनुमान देता है। चिकित्सक इसकी व्याख्या चिकित्सा इतिहास और प्रासंगिक दिशानिर्देशों के साथ करते हैं।"
      ],
      [
        /glucose|blood sugar|\bsugar\b|ग्लूकोज़|शुगर/,
        "Blood glucose test ke waqt blood mein sugar ki quantity hoti hai. Fasting status aur doosra context interpretation ko affect karte hain.",
        "Blood glucose is the amount of sugar in the blood at the time of the test. Fasting status and other context affect interpretation.",
        "रक्त ग्लूकोज़ जाँच के समय रक्त में शर्करा की मात्रा है। उपवास की स्थिति और अन्य संदर्भ परिणाम की व्याख्या को प्रभावित करते हैं।"
      ],
      [
        /triglyceride|ट्राइग्लिसराइड/,
        "Triglycerides blood mein fat ka ek type hain. Result ko full lipid panel aur clinical context ke saath samjha jaata hai.",
        "Triglycerides are a type of fat in the blood. The result is interpreted with the full lipid panel and clinical context.",
        "ट्राइग्लिसराइड रक्त में पाया जाने वाला एक प्रकार का वसा है। परिणाम को पूरी लिपिड जाँच और चिकित्सकीय संदर्भ के साथ समझा जाता है।"
      ],
      [
        /bmi|body mass index/,
        "BMI height aur weight par based screening measure hai. Yeh body composition ko directly measure ya health diagnose nahi karta.",
        "BMI is a screening measure based on height and weight. It does not directly measure body composition or diagnose a health condition.",
        "BMI लंबाई और वज़न पर आधारित जाँच का एक माप है। यह शरीर की संरचना सीधे नहीं मापता और न ही किसी स्वास्थ्य स्थिति का निदान करता है।"
      ]
    ];
    const definition = definitions.find(([pattern]) => pattern.test(normalized));
    if (definition) return localizedAgentReply(
      `${definition[1]} Patient ka naam ya ID denge to main authorized record mein available value dikha sakti hoon.`,
      `${definition[2]} Share a patient's name or ID if you want me to show values available in an authorized record.`,
      `${definition[3]} अधिकृत रिकॉर्ड में उपलब्ध मान देखने के लिए मरीज का नाम या ID दें।`
    );
  }
  if ((normalized.includes("risk") || normalized.includes("jokhim") || normalized.includes("जोखिम") || normalized.includes("संभावना")) && (normalized.includes("my") || normalized.includes("mera") || normalized.includes("meri") || normalized.includes("mere") || normalized.includes("chance") || normalized.includes("probability") || normalized.includes("kitna") || normalized.includes("मेरा") || normalized.includes("मेरे") || normalized.includes("मेरी") || normalized.includes("कितना"))) {
    return localizedAgentReply(
      `Main kisi individual ka heart disease hone ka chance estimate nahi kar sakti. Yeh prototype simple review rules use karta hai, validated risk model nahi. Clinician proper history aur validated tools se personal risk assess kar sakte hain.`,
      "I can't estimate an individual's chance of developing heart disease. This prototype uses simple review rules, not a validated risk model. A clinician can assess personal risk using a full history and validated tools.",
      "मैं किसी व्यक्ति में हृदय रोग होने की संभावना का अनुमान नहीं लगा सकती। यह प्रोटोटाइप सरल समीक्षा नियमों का उपयोग करता है, प्रमाणित जोखिम मॉडल का नहीं। चिकित्सक विस्तृत इतिहास और प्रमाणित उपकरणों से व्यक्तिगत जोखिम का आकलन कर सकते हैं।"
    );
  }
  if (normalized.includes("biomarker") || normalized.includes("flag") || normalized.includes("nishan") || normalized.includes("बायोमार्कर") || normalized.includes("संकेत")) {
    const flagged = patients.filter((record) => analyzePatient(record).length > 0);
    return flagged.length
      ? localizedAgentReply(
        `${flagged.length} authorized record${flagged.length === 1 ? "" : "s"} mein configured review flags mile. “Sabse zyada review flags kis record mein hain?” poochkar list dekhein. Yeh review prompts hain, diagnosis nahi.`,
        `${flagged.length} authorized record${flagged.length === 1 ? "" : "s"} have configured review flags. Ask “Which records have the most review flags?” to see the list. These are review prompts, not a diagnosis.`,
        `${flagged.length} अधिकृत रिकॉर्ड में निर्धारित समीक्षा संकेत मिले। सूची देखने के लिए पूछें, “किन रिकॉर्ड में सबसे अधिक समीक्षा संकेत हैं?” ये समीक्षा संकेत हैं, निदान नहीं।`
      )
      : localizedAgentReply(
        `Available records mein configured biomarker flags nahi mile. Missing measurements unknown hain, normal nahi maane jaate.`,
        "No configured biomarker flags were found in the available records. Missing measurements are unknown, not normal.",
        "उपलब्ध रिकॉर्ड में कोई निर्धारित बायोमार्कर संकेत नहीं मिला। अनुपलब्ध माप अज्ञात हैं, सामान्य नहीं।"
      );
  }
  if (asksAboutMetric && !patient) return localizedAgentReply(
    `Kis patient ki value chahiye? Patient ka poora naam ya ID batayein.`,
    "Which patient's value do you need? Send the patient's full name or ID.",
    "आपको किस मरीज का मान चाहिए? मरीज का पूरा नाम या ID बताएँ।"
  );
  return localizedAgentReply(
    `Main aapka sawaal poori tarah samajh nahi paayi. Patient ka naam/ID, review flags, missing details, ya blood pressure, LDL aur HbA1c jaise term ke baare mein pooch sakte hain.`,
    "I didn't fully understand your question. Ask about a patient's name or ID, review flags, missing details, or a term such as blood pressure, LDL, or HbA1c.",
    "मैं आपका सवाल पूरी तरह नहीं समझ पाई। मरीज के नाम या ID, समीक्षा संकेत, अनुपलब्ध जानकारी, या रक्तचाप, LDL अथवा HbA1c जैसे किसी शब्द के बारे में पूछें।"
  );
}

document.getElementById("openAgentBtn").addEventListener("click", () => openAgent());
document.getElementById("closeAgentBtn").addEventListener("click", closeAgent);
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  if (document.getElementById("registrationBackdrop").classList.contains("open")) closeRegistrationPrompt();
  else if (document.getElementById("agentPanel").classList.contains("open")) closeAgent();
});
document.getElementById("closeRegistrationBtn").addEventListener("click", () => closeRegistrationPrompt());
document.getElementById("dismissRegistrationBtn").addEventListener("click", () => closeRegistrationPrompt());
document.getElementById("registrationBackdrop").addEventListener("click", (event) => {
  if (event.target.id === "registrationBackdrop") closeRegistrationPrompt();
});
document.getElementById("inviteCodeBackdrop").addEventListener("click", (event) => {
  if (event.target.id === "inviteCodeBackdrop") closeRegistrationCode();
});
document.getElementById("closeInviteCodeBtn").addEventListener("click", closeRegistrationCode);
document.getElementById("dismissInviteCodeBtn").addEventListener("click", closeRegistrationCode);
document.getElementById("copyInviteCodeBtn").addEventListener("click", async () => {
  const code = document.getElementById("inviteCodeValue").textContent;
  if (!code) return;
  try {
    await navigator.clipboard.writeText(code);
    document.getElementById("inviteCodeStatus").textContent = "Code copied. Share it through an approved clinic channel.";
  } catch (error) {
    document.getElementById("inviteCodeStatus").textContent = `Could not copy the code (${error.message}). Select the code above to copy it manually.`;
  }
});
document.getElementById("agentForm").addEventListener("submit", (event) => {
  event.preventDefault();
  const input = document.getElementById("agentInput");
  const query = input.value.trim();
  if (!query) return;
  if (voiceListening && speechRecognition) speechRecognition.stop();
  stopAgentSpeech();
  addAgentMessage(query, "user");
  input.value = "";

  const messages = document.getElementById("agentMessages");
  const typing = document.createElement("div");
  typing.className = "agent-message assistant";
  typing.setAttribute("role", "status");
  typing.setAttribute("aria-label", "VITAL jawab taiyaar kar rahi hai");
  typing.innerHTML = '<span class="message-avatar">AI</span><div><p class="typing"><i></i><i></i><i></i></p></div>';
  messages.appendChild(typing);
  messages.scrollTop = messages.scrollHeight;

  const useOllama = document.getElementById("useOllamaAI").checked;
  const useRules = !useOllama || shouldUseLocalRuleEngine(query);
  const language = document.getElementById("assistantLanguage").value;
  window.setTimeout(async () => {
    if (useRules) {
      typing.remove();
      const localReply = generateAgentReply(query);
      const localSafetyNote = localizedAgentReply(
        "Patient records aur safety-sensitive questions local rule-based assistant ke paas rehte hain.",
        "Patient-record and safety-sensitive questions stay with the local rule-based assistant.",
        "मरीज के रिकॉर्ड और सुरक्षा-संबंधी सवाल स्थानीय नियम-आधारित सहायक के पास ही रहते हैं।"
      );
      addAgentMessage(useOllama
        ? `${localReply}<br><br><small class="agent-engine-label">${localSafetyNote}</small>`
        : localReply, "assistant", true);
      return;
    }

    try {
      await ensureCsrfToken();
      const response = await apiRequest("/api/assistant/ollama", {
        method: "POST",
        body: JSON.stringify({ message: query, language })
      });
      if (typeof response.reply !== "string" || !response.reply.trim()) {
        throw new Error("The local model returned an empty answer.");
      }
      const safeReply = escapeHTML(response.reply).replaceAll("\n", "<br>");
      const ollamaLabel = localizedAgentReply("Local Ollama", "Local Ollama", "स्थानीय Ollama");
      addAgentMessage(
        `<small class="agent-engine-label">${ollamaLabel} · ${escapeHTML(response.model)}</small><br>${safeReply}`,
        "assistant",
        true
      );
    } catch (error) {
      const localReply = generateAgentReply(query);
      const errorHeading = localizedAgentReply(
        "Local AI request poori nahi hui:",
        "The local AI request could not be completed:",
        "स्थानीय AI अनुरोध पूरा नहीं हो सका:"
      );
      const ruleLabel = localizedAgentReply("Rule-based reply", "Rule-based reply", "नियम-आधारित जवाब");
      addAgentMessage(
        `<strong>${errorHeading}</strong> ${escapeHTML(error.message)}<br><br><strong>${ruleLabel}</strong><br>${localReply}`,
        "assistant",
        true,
        agentMarkupSpeechText(localReply)
      );
    } finally {
      typing.remove();
    }
  }, 650);
});

function updateAssistantModeStatus() {
  const useOllama = document.getElementById("useOllamaAI").checked;
  const language = selectedAssistantReplyLanguage();
  const status = {
    auto: useOllama
      ? "Auto-detect follows the message language for Ollama; local rule-based replies use Hinglish."
      : "Auto-detect uses Hinglish; English or Hindi selection sets both reply text and speech.",
    en: useOllama
      ? "General replies use local Ollama in English. Patient-record and safety-sensitive replies also follow the selected language."
      : "Replies and spoken responses will be in English.",
    hi: useOllama
      ? "सामान्य जवाब स्थानीय Ollama से हिन्दी में मिलेंगे। मरीज के रिकॉर्ड और सुरक्षा-संबंधी जवाब भी चुनी गई भाषा में होंगे।"
      : "जवाब का टेक्स्ट और आवाज़ हिन्दी में होंगे।"
  };
  document.getElementById("assistantModeStatus").textContent = status[language] || status.auto;
}

document.getElementById("useOllamaAI").addEventListener("change", updateAssistantModeStatus);
document.getElementById("assistantLanguage").addEventListener("change", () => {
  const language = selectedAssistantReplyLanguage();
  const welcome = document.getElementById("assistantWelcome");
  if (welcome) {
    welcome.textContent = language === "en"
      ? "Hello! I'm VITAL. I can summarize authorized records, explain review flags and missing information, and describe common health terms in plain language. I'm not a clinician and can't diagnose, estimate personal risk, or recommend medicines or doses. Don't wait for this chat if symptoms are severe."
      : language === "hi"
        ? "नमस्ते! मैं VITAL हूँ। मैं अधिकृत रिकॉर्ड का सारांश दे सकती हूँ, समीक्षा संकेत और अनुपलब्ध जानकारी समझा सकती हूँ, और सामान्य स्वास्थ्य शब्द सरल भाषा में बता सकती हूँ। मैं चिकित्सक नहीं हूँ; निदान, व्यक्तिगत जोखिम का अनुमान या दवा/खुराक की सलाह नहीं देती। लक्षण गंभीर हों तो इस चैट का इंतज़ार न करें।"
        : "Namaste! Main VITAL hoon. Main authorized records ka summary, review prompts aur missing information samjha sakti hoon, aur common health terms ko simple zubaan mein explain kar sakti hoon. Main clinician nahi hoon: diagnosis, personal risk score, ya treatment/dawa ki salah nahi deti. Severe symptoms mein chat ka intezar na karein.";
  }
  updateAssistantModeStatus();
  if (speechRecognition) {
    speechRecognition.lang = assistantSpeechInputLanguage();
  }
});

function initializeVoiceAssistant() {
  const inputButton = document.getElementById("voiceInputBtn");
  const outputButton = document.getElementById("voiceOutputBtn");
  const feedback = document.getElementById("voiceFeedback");
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  const unavailable = [];

  if (window.speechSynthesis) {
    refreshAssistantVoice();
    window.speechSynthesis.addEventListener("voiceschanged", refreshAssistantVoice);
  }

  if (Recognition) {
    speechRecognition = new Recognition();
    speechRecognition.lang = assistantSpeechInputLanguage();
    speechRecognition.interimResults = true;
    speechRecognition.continuous = false;
    speechRecognition.onstart = () => {
      voiceListening = true;
      voiceTranscriptCaptured = false;
      voiceErrorMessage = "";
      inputButton.classList.add("voice-listening");
      inputButton.setAttribute("aria-label", "Awaaz input rokein");
      inputButton.setAttribute("aria-pressed", "true");
      inputButton.title = "Awaaz input rokein";
      feedback.textContent = "Sun rahi hoon. Aapke words message box mein aayenge—bhejne se pehle review karein.";
    };
    speechRecognition.onresult = (event) => {
      const finalParts = [];
      const interimParts = [];
      for (let index = event.resultIndex; index < event.results.length; index += 1) {
        const result = event.results[index];
        (result.isFinal ? finalParts : interimParts).push(result[0].transcript);
      }
      const finalTranscript = finalParts.join(" ").trim();
      const transcript = [finalTranscript, interimParts.join(" ").trim()].filter(Boolean).join(" ");
      if (transcript) document.getElementById("agentInput").value = transcript.slice(0, 500);
      if (finalTranscript) {
        voiceTranscriptCaptured = true;
        feedback.textContent = "Aapki awaaz capture ho gayi. Message check karke bhejein.";
      }
    };
    speechRecognition.onerror = (event) => {
      const messages = {
        "not-allowed": "Microphone permission nahi mili. Browser settings mein allow karein, ya message type karein.",
        "service-not-allowed": "Browser speech service available nahi hai. Aap message type kar sakte hain.",
        "no-speech": "Awaaz sunai nahi di. Mic dabakar phir try karein.",
        network: "Voice recognition connect nahi ho paayi. Aap message type kar sakte hain."
      };
      voiceErrorMessage = messages[event.error] || `Awaaz se input shuru nahi hua (${event.error || "unknown error"}). Aap type kar sakte hain.`;
      feedback.textContent = voiceErrorMessage;
    };
    speechRecognition.onend = () => {
      voiceListening = false;
      inputButton.classList.remove("voice-listening");
      inputButton.setAttribute("aria-label", "Awaaz se sawaal poochhein");
      inputButton.setAttribute("aria-pressed", "false");
      inputButton.title = "Awaaz se sawaal poochhein";
      if (!voiceErrorMessage && !voiceTranscriptCaptured) {
        feedback.textContent = "Awaaz se input ruk gaya. Mic dobara dabayein ya message type karein.";
      }
    };
  } else {
    inputButton.disabled = true;
    inputButton.title = "Is browser mein voice input supported nahi hai";
    unavailable.push("Is browser mein voice input available nahi hai; aap type kar sakte hain.");
  }

  if (!window.speechSynthesis || !window.SpeechSynthesisUtterance) {
    outputButton.disabled = true;
    outputButton.title = "Is browser mein voice replies supported nahi hain";
    unavailable.push("Is browser mein voice replies available nahi hain.");
  }

  if (unavailable.length) feedback.textContent = unavailable.join(" ");
  else feedback.textContent = "";

  inputButton.addEventListener("click", () => {
    if (!speechRecognition) return;
    if (voiceListening) {
      speechRecognition.stop();
      return;
    }
    voiceErrorMessage = "";
    voiceTranscriptCaptured = false;
    feedback.textContent = "Mic shuru ho raha hai…";
    try {
      speechRecognition.start();
    } catch (error) {
      feedback.textContent = `Awaaz se input shuru nahi hua: ${error.message}. Aap type kar sakte hain.`;
    }
  });

  outputButton.addEventListener("click", () => {
    if (!window.speechSynthesis || !window.SpeechSynthesisUtterance) return;
    if (!spokenRepliesEnabled) {
      refreshAssistantVoice();
      if (!selectedAssistantVoice()) {
        feedback.textContent = document.getElementById("assistantLanguage").value === "en"
            ? "No English voice was found. Enable an English text-to-speech voice in your device or browser settings."
            : document.getElementById("assistantLanguage").value === "hi"
              ? "हिन्दी की आवाज़ नहीं मिली। डिवाइस या ब्राउज़र सेटिंग में हिन्दी टेक्स्ट-टू-स्पीच आवाज़ चालू करें।"
              : "Is browser mein Hindi voice nahi mili. Device/browser settings mein Hindi text-to-speech voice enable karein.";
        return;
      }
    }
    spokenRepliesEnabled = !spokenRepliesEnabled;
    outputButton.setAttribute("aria-pressed", String(spokenRepliesEnabled));
    document.getElementById("voiceOutputLabel").textContent = spokenRepliesEnabled ? "Stop" : "Read reply";
    outputButton.setAttribute("aria-label", spokenRepliesEnabled ? "Stop reading VITAL's reply" : "Read VITAL's replies aloud");
    outputButton.title = spokenRepliesEnabled ? "Stop reading VITAL's reply" : "Read VITAL's replies aloud";
    if (spokenRepliesEnabled) {
      feedback.textContent = localizedAgentReply(
        "Sirf VITAL ka jawab padha jaata hai; female voice mile to use prefer kiya jaata hai.",
        "Only VITAL's answer is read aloud; a female voice is preferred when available.",
        "केवल VITAL का जवाब पढ़ा जाएगा; उपलब्ध होने पर महिला आवाज़ को प्राथमिकता दी जाएगी।"
      );
      const previousReply = Array.from(document.querySelectorAll(".agent-message.assistant p[data-speech-text]"))
        .filter((paragraph) => !paragraph.classList.contains("typing")).pop();
      if (previousReply) speakAgentText(previousReply.dataset.speechText || agentSpeechText(previousReply));
    } else {
      stopAgentSpeech();
      feedback.textContent = localizedAgentReply("Voice replies pause hain.", "Voice replies are paused.", "आवाज़ में जवाब बंद हैं।");
    }
  });
}

initializeVoiceAssistant();

document.querySelectorAll("[data-query]").forEach((button) => {
  button.addEventListener("click", () => {
    document.getElementById("agentInput").value = button.dataset.query;
    document.getElementById("agentForm").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
});

document.querySelectorAll("[data-agent-action]").forEach((button) => {
  button.addEventListener("click", () => {
    document.getElementById("agentInput").value = button.dataset.agentAction === "priorities"
      ? "What should I review today?"
      : "What should I ask my doctor?";
    document.getElementById("agentForm").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
});

document.getElementById("addPatientBtn").addEventListener("click", openModal);
document.getElementById("closeModal").addEventListener("click", closeModal);
document.getElementById("cancelModal").addEventListener("click", closeModal);
document.getElementById("modalBackdrop").addEventListener("click", (event) => {
  if (event.target.id === "modalBackdrop") closeModal();
});

document.getElementById("searchInput").addEventListener("input", (event) => {
  searchTerm = event.target.value.trim().toLowerCase();
  currentPage = 1;
  renderPatients();
  window.clearTimeout(event.target.searchOpenTimer);
  event.target.searchOpenTimer = window.setTimeout(() => {
    const exact = patients.find((patient) =>
      patient.name.toLowerCase() === searchTerm || patient.id.toLowerCase() === searchTerm);
    if (exact) openPatientProfile(exact.id);
  }, 500);
});

document.getElementById("searchInput").addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    event.preventDefault();
    openFirstSearchResult("searchInput");
  }
});

document.querySelectorAll(".risk-tab").forEach((tab) => {
  tab.addEventListener("click", () => {
    document.querySelectorAll(".risk-tab").forEach((item) => item.classList.remove("active"));
    tab.classList.add("active");
    activeFilter = tab.dataset.filter;
    currentPage = 1;
    renderPatients();
  });
});

document.getElementById("patientPagination").addEventListener("click", (event) => {
  const button = event.target.closest("[data-page-number]");
  if (!button || button.disabled) return;
  currentPage = Number(button.dataset.pageNumber);
  renderPatients();
});

document.getElementById("patientForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (isSavingPatient) return;
  const form = event.currentTarget;
  const saveButton = document.getElementById("savePatientBtn");
  const saveStatus = document.getElementById("patientSaveStatus");
  if (currentRole !== "doctor") {
    saveStatus.textContent = "Only an authorized doctor account can create patient records.";
    return;
  }

  isSavingPatient = true;
  saveButton.disabled = true;
  saveStatus.textContent = "Saving this check-in to MySQL...";
  let patient;
  let patientName;
  let registrationCode;
  try {
    const data = new FormData(form);
    const regionOption = data.get("regionOption");
    const manualRegion = data.get("region").trim();
    const values = {
      name: data.get("name").trim(),
      sex: data.get("sex") || null,
      age: parseNumeric(data.get("age")),
      bmi: parseNumeric(data.get("bmi")),
      systolic: parseNumeric(data.get("systolic")),
      diastolic: parseNumeric(data.get("diastolic")),
      ldl: parseNumeric(data.get("ldl")),
      hdl: parseNumeric(data.get("hdl")),
      triglycerides: parseNumeric(data.get("triglycerides")),
      glucose: parseNumeric(data.get("glucose")),
      hba1c: parseNumeric(data.get("hba1c")),
      hemoglobin: parseNumeric(data.get("hemoglobin")),
      mcv: parseNumeric(data.get("mcv")),
      smoker: parseBoolean(data.get("smoker")),
      family: parseBoolean(data.get("family")),
      country: data.get("country").trim() || null,
      region: (regionOption && regionOption !== manualRegionValue ? regionOption : manualRegion).trim() || null,
      familyHistoryDetails: data.get("familyHistoryDetails").trim() || null,
      dietPattern: data.get("dietPattern") || null,
      fruitVegServings: parseNumeric(data.get("fruitVegServings")),
      sodiumFrequency: data.get("sodiumFrequency") || null,
      saturatedFatFrequency: data.get("saturatedFatFrequency") || null,
      sugaryDrinkFrequency: data.get("sugaryDrinkFrequency") || null,
      problem: data.get("problem").trim(),
      onset: data.get("onset"),
      symptoms: data.getAll("symptoms"),
      conditions: data.getAll("conditions")
    };
    patientName = values.name;
    const nameParts = values.name.split(/\s+/).filter(Boolean);
    const initials = (nameParts[0]?.[0] || "P") + (nameParts[1]?.[0] || "");
    patient = {
      id: "",
      name: values.name,
      initials: initials.toUpperCase(),
      age: values.age,
      sex: values.sex,
      systolic: values.systolic,
      diastolic: values.diastolic,
      bp: `${values.systolic}/${values.diastolic}`,
      ldl: values.ldl,
      hdl: values.hdl,
      triglycerides: values.triglycerides,
      hba1c: values.hba1c,
      hemoglobin: values.hemoglobin,
      mcv: values.mcv,
      bmi: values.bmi,
      glucose: values.glucose,
      smoker: values.smoker,
      family: values.family,
      country: values.country,
      region: values.region,
      familyHistoryDetails: values.familyHistoryDetails,
      dietPattern: values.dietPattern,
      fruitVegServings: values.fruitVegServings,
      sodiumFrequency: values.sodiumFrequency,
      saturatedFatFrequency: values.saturatedFatFrequency,
      sugaryDrinkFrequency: values.sugaryDrinkFrequency,
      problem: values.problem,
      onset: values.onset,
      symptoms: values.symptoms,
      conditions: values.conditions
    };
    const response = await apiRequest("/api/patients", {
      method: "POST",
      body: JSON.stringify({ patient })
    });
    patient = normalizeLoadedPatient(response.patient);
    registrationCode = response.registration_code;
  } catch (error) {
    const message = `Could not save this patient: ${error.message}`;
    saveStatus.textContent = message;
    showToast(message);
    return;
  } finally {
    isSavingPatient = false;
    saveButton.disabled = false;
  }

  patients.unshift(patient);
  datasetSource = "MySQL";
  closeModal();
  activeFilter = "all";
  currentPage = 1;
  document.querySelectorAll(".risk-tab").forEach((item) => item.classList.remove("active"));
  document.querySelector('.risk-tab[data-filter="all"]').classList.add("active");
  renderPatients();
  showToast(`${patientName} saved to MySQL. Review flags are not a diagnosis.`);
  showRegistrationCode(registrationCode, patient.id, patient.name);
  form.reset();
});

document.getElementById("patientRows").addEventListener("click", (event) => {
  const button = event.target.closest("[data-patient]");
  if (!button) return;
  openPatientProfile(button.dataset.patient);
});

document.getElementById("allPatientRows").addEventListener("click", (event) => {
  const button = event.target.closest("[data-patient]");
  if (button) openPatientProfile(button.dataset.patient);
});

document.getElementById("alertList").addEventListener("click", (event) => {
  const button = event.target.closest("[data-patient]");
  if (button) openPatientProfile(button.dataset.patient);
});

document.getElementById("patientsSearch").addEventListener("input", () => {
  directoryPage = 1;
  renderPatientDirectory();
});
document.getElementById("patientsSearch").addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    event.preventDefault();
    openFirstSearchResult("patientsSearch");
  }
});
document.getElementById("directoryPagination").addEventListener("click", (event) => {
  const button = event.target.closest("[data-directory-page]");
  if (!button || button.disabled) return;
  directoryPage = Number(button.dataset.directoryPage);
  renderPatientDirectory();
});

document.getElementById("filterButton").addEventListener("click", () => {
  const next = activeFilter === "all" ? "High" : activeFilter === "High" ? "Moderate" : activeFilter === "Moderate" ? "Low" : "all";
  document.querySelectorAll(".risk-tab").forEach((item) => {
    item.classList.toggle("active", item.dataset.filter === next);
  });
  activeFilter = next;
  currentPage = 1;
  renderPatients();
});

document.querySelectorAll("[data-page]").forEach((item) => {
  item.addEventListener("click", () => navigateToPage(item.dataset.page));
});

const modelDiagnosticsToggle = document.getElementById("modelDiagnosticsToggle");
modelDiagnosticsToggle.addEventListener("click", async () => {
  const panel = document.getElementById("modelDiagnosticsPanel");
  const isExpanded = modelDiagnosticsToggle.getAttribute("aria-expanded") === "true";
  modelDiagnosticsToggle.setAttribute("aria-expanded", String(!isExpanded));
  panel.hidden = isExpanded;
  modelDiagnosticsToggle.textContent = isExpanded ? "Show diagnostics" : "Hide diagnostics";
  if (!isExpanded && !modelDiagnosticsLoaded && !modelDiagnosticsLoading) {
    modelDiagnosticsLoading = true;
    modelDiagnosticsLoaded = await loadModelDiagnostics();
    modelDiagnosticsLoading = false;
  }
});

document.getElementById("riskProfileForm").addEventListener("submit", (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const formData = new FormData(form);
  const rawAge = String(formData.get("age") || "").trim();
  const profile = {
    name: String(formData.get("name") || "").trim(),
    age: rawAge ? Number(rawAge) : null,
    sex: String(formData.get("sex") || "").trim() || null,
    smoker: formData.get("smoker") === "" ? null : Number(formData.get("smoker")),
    family: formData.get("family") === "" ? null : Number(formData.get("family")),
    conditions: formData.getAll("conditions").map(String)
  };
  conditionMarkerFields.forEach(({ key }) => {
    const rawValue = String(formData.get(key) || "").trim();
    profile[key] = rawValue ? Number(rawValue) : null;
  });
  profile.demoScenario = pendingDemoScenario;
  pendingDemoScenario = null;
  const hasMeasurements = conditionMarkerFields.some(({ key }) => Number.isFinite(profile[key]));
  const hasKnownContext = profile.conditions.length > 0 || profile.smoker !== null || profile.family !== null;
  const status = document.getElementById("riskProfileStatus");
  if (!profile.name) {
    status.textContent = "Enter a patient name.";
    return;
  }
  if (!hasMeasurements && !Number.isFinite(profile.age) && !profile.sex && !hasKnownContext) {
    status.textContent = "Enter age, relevant history, or at least one numeric health measurement to review.";
    return;
  }

  manualRiskProfile = profile;
  status.textContent = hasMeasurements
    ? `Showing review flags and a descriptive comparison with ${patients.length.toLocaleString()} loaded records.`
    : "Showing review flags only; no biomarker comparison is available.";
  renderRiskDashboard(profile);
});

function loadDemoScenario(scenarioId = document.getElementById("demoCaseSelect").value) {
  const scenario = demoScenarios[scenarioId];
  if (!scenario) {
    showToast("Choose a valid sample scenario.");
    return;
  }

  const form = document.getElementById("riskProfileForm");
  form.reset();
  Object.entries(scenario.fields).forEach(([name, value]) => {
    const field = form.elements.namedItem(name);
    if (field) field.value = value;
  });
  pendingDemoScenario = scenario.label;
  form.requestSubmit();
  document.getElementById("riskDashboard").scrollIntoView({ behavior: "smooth", block: "start" });
}

document.getElementById("loadDemoCase").addEventListener("click", () => loadDemoScenario());
document.getElementById("startGuidedDemo").addEventListener("click", () => {
  navigateToPage("riskAnalysis");
  document.getElementById("demoCaseSelect").value = "multiple-flags";
  loadDemoScenario("multiple-flags");
});

document.getElementById("riskMetricSelect").addEventListener("change", () => {
  if (manualRiskProfile) renderRiskComparisonChart(manualRiskProfile);
});

document.querySelectorAll("[data-open-add]").forEach((button) => button.addEventListener("click", openModal));
document.getElementById("closeProfile").addEventListener("click", closeProfile);
document.getElementById("closeProfileFooter").addEventListener("click", closeProfile);
document.getElementById("profileBackdrop").addEventListener("click", (event) => {
  if (event.target.id === "profileBackdrop") closeProfile();
});

document.getElementById("migrateLegacyBtn").addEventListener("click", async (event) => {
  if (!legacyPatientRecords?.length || currentRole !== "doctor") return;
  const button = event.currentTarget;
  const status = document.getElementById("legacyMigrationStatus");
  button.disabled = true;
  status.textContent = `Importing ${legacyPatientRecords.length} legacy records into MySQL...`;
  try {
    const response = await apiRequest("/api/patients/import", {
      method: "POST",
      body: JSON.stringify({ patients: legacyPatientRecords, mode: "append" })
    });
    patients = response.patients.map(normalizeLoadedPatient);
    datasetSource = "MySQL";
    renderPatients();
    legacyPatientRecords = null;
    button.hidden = true;
    try {
      localStorage.removeItem("vital-ai-patients");
      localStorage.removeItem("vital-ai-dataset-source");
      status.textContent = `Imported ${response.imported_count} legacy records into MySQL and removed the old browser copy.`;
    } catch (error) {
      status.textContent = `Imported records into MySQL, but could not remove the old browser copy: ${error.message}.`;
    }
  } catch (error) {
    status.textContent = `Legacy migration failed: ${error.message}. The browser copy was not removed.`;
  } finally {
    button.disabled = false;
  }
});

document.getElementById("datasetFile").addEventListener("change", async (event) => {
  const file = event.target.files[0];
  if (!file) return;
  const status = document.getElementById("importStatus");
  status.textContent = `Reading ${file.name} locally...`;
  try {
    const extension = file.name.split(".").pop().toLowerCase();
    if (!["csv", "xlsx", "xls"].includes(extension)) throw new Error("Choose a CSV file or Excel workbook (.csv, .xlsx, or .xls).");
    if (extension === "csv") {
      status.textContent = `Uploading ${file.name} directly to the authenticated import service...`;
      const upload = new FormData();
      upload.set("file", file);
      upload.set("mode", document.getElementById("importMode").value);
      const response = await apiRequest("/api/patients/import-csv", {
        method: "POST",
        body: upload
      });
      status.textContent = `Imported ${response.imported_count.toLocaleString()} marker rows from ${file.name}. Loading authorized records...`;
      const records = await apiRequest("/api/patients");
      patients = records.patients.map(normalizeLoadedPatient);
      datasetSource = "MySQL";
      currentPage = 1;
      directoryPage = 1;
      renderPatients();
      status.textContent = `Imported ${response.imported_count.toLocaleString()} rows from ${file.name} into MySQL. The supplied Condition labels are not heart-disease outcomes; age, sex, names, and patient IDs were not present in the file.`;
      showToast(`Imported ${response.imported_count.toLocaleString()} CSV rows into MySQL`);
      return;
    }
    const imported = mapExcelPatients(await file.arrayBuffer());
    status.textContent = `Importing ${imported.length} rows into MySQL...`;
    const response = await apiRequest("/api/patients/import", {
      method: "POST",
      body: JSON.stringify({ patients: imported, mode: document.getElementById("importMode").value })
    });
    patients = response.patients.map(normalizeLoadedPatient);
    datasetSource = "MySQL";
    renderPatients();
    const preservationNote = response.mode === "replace"
      ? " Patient records linked to existing accounts were preserved."
      : " Matching patient IDs were updated.";
    status.textContent = `Imported ${response.imported_count} rows from ${file.name} into MySQL.${preservationNote} Verify units and mapping.`;
    showToast(`Imported ${response.imported_count} patient records into MySQL`);
  } catch (error) {
    status.textContent = `Import failed: ${error.message}`;
  } finally {
    event.target.value = "";
  }
});

document.getElementById("exportExcelBtn").addEventListener("click", exportPatientsExcel);
document.getElementById("templateDownloadBtn").addEventListener("click", downloadExcelTemplate);
document.getElementById("testDatabaseBtn").addEventListener("click", async (event) => {
  const button = event.currentTarget;
  const status = document.getElementById("databaseStatus");
  button.disabled = true;
  status.className = "";
  status.textContent = "Checking the authenticated MySQL connection...";
  try {
    const response = await apiRequest("/api/database/status");
    status.classList.add("database-connected");
    status.textContent = `Connected to MySQL database "${response.database}".`;
  } catch (error) {
    status.classList.add("database-error");
    status.textContent = `Database connection failed: ${error.message}`;
  } finally {
    button.disabled = false;
  }
});

document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  if (document.getElementById("inviteCodeBackdrop").classList.contains("open")) closeRegistrationCode();
  else {
    closeModal();
    closeProfile();
    closeAgent();
  }
});

showPublicDashboard();
