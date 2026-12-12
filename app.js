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
let preferredAssistantVoice = null;
let currentPage = 1;
let directoryPage = 1;
let conditionPredictionRequestId = 0;
let manualRiskProfile = null;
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
    insights.push("Agar high-sodium foods aksar lete hain aur BP flag aaya hai, to clinician se dono par baat karna useful ho sakta hai. Isse yeh prove nahi hota ki diet se reading badhi.");
  }
  if (often(patient.saturatedFatFrequency) && hasLdlFlag) {
    insights.push("Agar saturated-fat foods aksar lete hain aur LDL-C result bhi available hai, to clinician ya dietitian se apne liye sahi guidance pooch sakte hain. Yeh causal conclusion nahi hai.");
  }
  if (often(patient.sugaryDrinkFrequency) && hasGlucoseFlag) {
    insights.push("Sugary drinks aksar peene aur glucose-related result ke baare mein clinician ya dietitian se baat kar sakte hain. Result ko clinical context mein samajhna chahiye; yeh diagnosis nahi hai.");
  }
  if (Number.isFinite(patient.fruitVegServings) && patient.fruitVegServings < 5) {
    insights.push(`Reported fruit/vegetable intake lagbhag ${patient.fruitVegServings} servings roz hai. General targets jagah aur individual needs ke hisaab se badalte hain; clinician/dietitian se practical options poochhein.`);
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
  document.getElementById("riskPatientMeasures").innerHTML = conditionMarkerFields.map(({ key, label, unit }) => `
    <div><span>${escapeHTML(label)}</span><strong>${Number.isFinite(profile[key])
      ? `${new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(profile[key])} ${escapeHTML(unit)}`
      : "Not entered"}</strong></div>`).join("");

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
    chart.innerHTML = '<text x="20" y="40">Enter a health measurement to compare.</text>';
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
    }
  ];
  document.getElementById("profileTitle").textContent = patient.name;
  document.getElementById("profileContent").innerHTML = `
    <div class="profile-summary"><div><strong>Record ID: ${escapeHTML(patient.id)}</strong></div></div>
    <section class="patient-condition-comparison" id="conditionPredictionResult" data-patient-id="${escapeHTML(patient.id)}" aria-live="polite">
      <h3>Dataset report comparison</h3>
      <p>Comparing this patient's measurements with report medians by supplied condition label.</p>
    </section>
    ${recordSections.map(({ title, fields }) => `
      <h3>${escapeHTML(title)}</h3>
      <div class="profile-grid">${fields.map(({ label, value, unit = "" }) => `
        <div><span>${escapeHTML(label)}</span><strong>${recordValue(value)}${value !== null && value !== undefined && value !== "" ? escapeHTML(unit) : ""}</strong></div>`).join("")}
      </div>`).join("")}`;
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

function patientNotFoundReply(patientName) {
  const name = patientName ? escapeHTML(patientName) : "Yeh patient";
  if (currentRole === "patient") {
    return `${name} ka record aapke account se linked nahi mila. Privacy ke liye main doosre patients ka data nahi dikha sakti.`;
  }
  if (currentRole === "doctor") {
    return `${name} ka record aapke authorized dataset mein nahi mila.`;
  }
  return `${name} ka record public view mein available nahi hai.`;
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
  if (!spokenRepliesEnabled || !window.speechSynthesis || !window.SpeechSynthesisUtterance || !text) return;
  refreshAssistantVoice();
  if (!preferredAssistantVoice) {
    document.getElementById("voiceFeedback").textContent =
      "Is browser mein pehchani hui female Hindi voice nahi mili. Device par female Hindi voice enable karein.";
    return;
  }
  window.speechSynthesis.cancel();
  const utterance = new window.SpeechSynthesisUtterance(text);
  utterance.voice = preferredAssistantVoice;
  utterance.lang = preferredAssistantVoice.lang || "hi-IN";
  window.speechSynthesis.speak(utterance);
}

function refreshAssistantVoice() {
  if (!window.speechSynthesis) return;
  const voices = window.speechSynthesis.getVoices();
  const femaleVoiceName = /female|heera|kalpana|swara|veena|neerja|sangeeta|raveena|aditi|priya|meera|google.*(hindi|हिन्दी)|(hindi|हिन्दी).*google/i;
  const isHindi = (voice) => /^hi(?:-|_)?in\b/i.test(voice.lang);
  const isIndianEnglish = (voice) => /^en(?:-|_)?in\b/i.test(voice.lang);
  preferredAssistantVoice =
    voices.find((voice) => isHindi(voice) && femaleVoiceName.test(voice.name)) ||
    voices.find((voice) => isIndianEnglish(voice) && femaleVoiceName.test(voice.name)) ||
    voices.find((voice) => femaleVoiceName.test(voice.name)) ||
    null;
}

function addAgentMessage(text, role = "assistant", isHTML = false) {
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
  body.appendChild(paragraph);
  messages.appendChild(message);
  messages.scrollTop = messages.scrollHeight;
  if (role === "assistant") speakAgentText(paragraph.innerText);
  return message;
}

function findMentionedPatients(query) {
  const words = query.toLowerCase().match(/[a-z0-9-]+/g) || [];
  return patients.filter((patient) => {
    const nameParts = patient.name.toLowerCase().split(/\s+/);
    return query.toLowerCase().includes(patient.name.toLowerCase()) ||
      words.includes(patient.id.toLowerCase()) ||
      nameParts.some((part) => part.length > 2 && words.includes(part));
  });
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

function summarizeAgentPatient(patient) {
  const factors = analyzePatient(patient);
  const factorText = factors.length
    ? factors.slice(0, 4).map((factor) => `${escapeHTML(hinglishFlagName(factor.name))} (${escapeHTML(factor.detail)})`).join("<br>")
    : "Available information ke basis par koi configured review flag trigger nahi hua.";
  const measurements = [
    Number.isFinite(patient.systolic) && Number.isFinite(patient.diastolic) && `Blood pressure: ${patient.systolic}/${patient.diastolic} mmHg`,
    Number.isFinite(patient.ldl) && `LDL-C: ${patient.ldl} mg/dL`,
    Number.isFinite(patient.hdl) && `HDL-C: ${patient.hdl} mg/dL`,
    Number.isFinite(patient.triglycerides) && `Triglycerides: ${patient.triglycerides} mg/dL`,
    Number.isFinite(patient.glucose) && `Glucose: ${patient.glucose} mg/dL`,
    Number.isFinite(patient.hba1c) && `HbA1c: ${patient.hba1c}%`
  ].filter(Boolean);
  return `<strong>${escapeHTML(patient.name)}</strong> · umar ${formatValue(patient.age)} saal<br>` +
    `${measurements.length ? `<strong>Available measurements</strong><br>${measurements.map(escapeHTML).join("<br>")}<br>` : ""}` +
    `<strong>Review prompts</strong><br>${factorText}<br><br>` +
    `Yeh sirf available fields par based hain. Missing values unknown hain, normal nahi maane jaate. Kya main kisi result ko samjhaun?`;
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

  if (/(chest pain|chest discomfort|severe shortness of breath|trouble breathing|fainting|face or arm weakness|speech trouble|seene mein dard|seene ka dard|saans lene mein takleef|saans nahi aa|behosh|bolne mein dikkat|chehre ya haath mein kamzori)/.test(normalized)) {
    return `Agar abhi severe chest pain, saans lene mein bahut takleef, behoshi, ya achanak chehre/haath mein kamzori ya bolne mein dikkat ho rahi hai, turant apne local emergency number par call karein. Main emergency assess nahi kar sakti.`;
  }
  if (/^(hi|hello|hey|namaste|namaskar|good morning|good afternoon|good evening)[!. ]*$/.test(normalized)) {
    return `Namaste! Main aapke account ke records, biomarker values, review flags aur missing information samajhne mein help kar sakti hoon. Aap Hinglish mein pooch sakte hain.`;
  }
  if (/^(thanks|thank you|thx|got it|shukriya|dhanyavaad|theek hai)[!. ]*$/.test(normalized)) {
    return `Aapka welcome! Kisi result ko samajhna ho ya record ka summary chahiye ho, pooch lijiye.`;
  }
  if (normalized.includes("help") || normalized.includes("madad") || normalized.includes("what can you do") || normalized.includes("how do i use")) {
    return `Main yeh kar sakti hoon:<br>• Patient ka naam ya ID dekar uske authorized record ka summary.<br>• Sabse zyada rule-based review flags wale records dhoondhna.<br>• Biomarker ya measurement ka matlab batana.<br>• Missing fields aur reported diet/family-history context dikhana.<br><br>Aap kis cheez se shuru karna chahenge?`;
  }
  if (ambiguousPatientReference) {
    return `Is naam se ek se zyada records match ho rahe hain. Sahi record ke liye patient ka poora naam ya ID bhejein.`;
  }
  if (unmatchedPatientName) {
    showRegistrationPrompt(unmatchedPatientName);
    return patientNotFoundReply(unmatchedPatientName);
  }
  const asksForValue = /\b(value|reading|measurement|result|recorded|how much|what is|what's|show me|kya hai|batao|batayein|kitna|kitni|dikhao|dikhaiye)\b/.test(normalized);
  const asksAboutMetric = /blood pressure|\bbp\b|\bldl\b|\bhdl\b|cholesterol|triglyceride|hba1c|\ba1c\b|glucose|blood sugar|\bsugar\b|\bbmi\b/.test(normalized);
  const asksForPatientData = /\b(record|data|details?|summary|report|profile|dikhao|dikhaiye|batao|batayein|kaisa|kaisi|kya hai)\b/.test(normalized);
  if (asksForPatientData && !mentionedPatient && /\b(?:ka|ki|ke)\b/.test(normalized) && requestedPatientName) {
    showRegistrationPrompt(requestedPatientName);
    return patientNotFoundReply(requestedPatientName);
  }
  if (patient && asksForValue) {
    const measurements = [
      { pattern: /blood pressure|\bbp\b/, label: "blood pressure", getValue: (record) => Number.isFinite(record.systolic) && Number.isFinite(record.diastolic) ? `${record.systolic}/${record.diastolic} mmHg` : null },
      { pattern: /ldl/, label: "LDL cholesterol", getValue: (record) => Number.isFinite(record.ldl) ? `${record.ldl} mg/dL` : null },
      { pattern: /\bhdl\b/, label: "HDL cholesterol", getValue: (record) => Number.isFinite(record.hdl) ? `${record.hdl} mg/dL` : null },
      { pattern: /triglyceride/, label: "triglycerides", getValue: (record) => Number.isFinite(record.triglycerides) ? `${record.triglycerides} mg/dL` : null },
      { pattern: /hba1c|a1c/, label: "HbA1c", getValue: (record) => Number.isFinite(record.hba1c) ? `${record.hba1c}%` : null },
      { pattern: /glucose|blood sugar|\bsugar\b/, label: "blood glucose", getValue: (record) => Number.isFinite(record.glucose) ? `${record.glucose} mg/dL` : null },
      { pattern: /\bbmi\b|body mass index/, label: "BMI", getValue: (record) => Number.isFinite(record.bmi) ? String(record.bmi) : null }
    ];
    const measurement = measurements.find((item) => item.pattern.test(normalized));
    if (measurement) {
      const value = measurement.getValue(patient);
      return value
        ? `${escapeHTML(patient.name)} ka recorded ${measurement.label} <strong>${escapeHTML(value)}</strong> hai. Yeh dataset ki value hai, diagnosis nahi.`
        : `${escapeHTML(patient.name)} ke record mein ${measurement.label} ki value available nahi hai.`;
    }
  }
  if (/(which|who|top|most|kaun|kis|sabse|zyada)/.test(normalized) &&
    /(risk|flag|priorit|review|high|zyada)/.test(normalized)) {
    const ranked = patients.map((record) => ({ record, flags: analyzePatient(record) }))
      .filter((item) => item.flags.length)
      .sort((a, b) => b.flags.length - a.flags.length)
      .slice(0, 5);
    if (!ranked.length) {
      return `Available records mein koi configured review flag nahi mila. Yeh sirf available data aur rules par based hai; iska matlab yeh nahi ki risk bilkul nahi hai.`;
    }
    return `<strong>Sabse zyada review flags wale records</strong><br>${ranked.map(({ record, flags }, index) =>
      `${index + 1}. ${escapeHTML(record.name)} — ${flags.length} flags (${escapeHTML(hinglishFlagName(flags[0].name))})`
    ).join("<br>")}<br><br>Yeh rule-based review list hai, disease prediction ya clinical triage nahi.`;
  }
  if (normalized.includes("missing") || normalized.includes("incomplete") || normalized.includes("what information") || normalized.includes("kaunsi detail") || normalized.includes("kya missing")) {
    if (!patient) return `Kis patient ka record check karun? Unka poora naam ya patient ID likhein.`;
    const labels = {
      age: "umar", sex: "sex", systolic: "systolic blood pressure", diastolic: "diastolic blood pressure",
      ldl: "LDL cholesterol", hdl: "HDL cholesterol", hba1c: "HbA1c", triglycerides: "triglycerides",
      hemoglobin: "hemoglobin", mcv: "MCV", bmi: "BMI", glucose: "blood glucose", smoker: "tobacco use", family: "family history"
    };
    const missing = missingFields(patient).map((field) => labels[field] || field);
    return missing.length
      ? `<strong>${escapeHTML(patient.name)} ke missing fields</strong><br>${missing.map(escapeHTML).join(", ")}<br><br>Unknown values ko normal nahi maana jaata.`
      : `${escapeHTML(patient.name)} ke liye yahan check kiye gaye fields missing nahi dikh rahe. Baaki clinical history phir bhi review karein.`;
  }
  if (normalized.includes("risk factor") || normalized.includes("compare") || normalized.includes("jokhim ke factor")) {
    if (!patient) {
      return `Common heart-health factors mein blood pressure, cholesterol, diabetes, tobacco use, umar, kidney disease aur family history shamil ho sakte hain. Patient ka naam ya ID denge to main authorized record ke review flags dikha sakti hoon. Main validated risk score calculate nahi karti.`;
    }
    const factors = analyzePatient(patient);
    const factorText = factors.length
      ? factors.slice(0, 5).map((factor) => `${escapeHTML(hinglishFlagName(factor.name))} (${escapeHTML(factor.detail)})`).join("<br>")
      : "Available information se koi configured review flag trigger nahi hua.";
    return `<strong>${escapeHTML(patient.name)} ke review flags</strong><br>${factorText}<br><br>Measurements verify karke clinician se discuss karein. Yeh diagnosis ya validated heart-risk estimate nahi hai.`;
  }
  if (normalized.includes("diet") || normalized.includes("khana") || normalized.includes("location") || normalized.includes("family history") || normalized.includes("parivaar ka itihaas")) {
    if (!patient) return `Kis patient ka context check karun? Unka poora naam ya ID likhein.`;
    const location = [patient.region, patient.country].filter(Boolean).map(escapeHTML).join(", ") || "Nahi diya gaya";
    const diet = [
      patient.dietPattern && `Khaane ka pattern: ${escapeHTML(patient.dietPattern)}`,
      Number.isFinite(patient.fruitVegServings) && `Fruit aur vegetables: ${patient.fruitVegServings} servings/day`,
      patient.sodiumFrequency && `Zyada namak wale foods: ${escapeHTML(patient.sodiumFrequency)}`,
      patient.saturatedFatFrequency && `Zyada saturated-fat foods: ${escapeHTML(patient.saturatedFatFrequency)}`,
      patient.sugaryDrinkFrequency && `Sugary drinks: ${escapeHTML(patient.sugaryDrinkFrequency)}`
    ].filter(Boolean);
    const family = patient.family === 1
      ? `Reported family history: ${escapeHTML(patient.familyHistoryDetails || "Haan")}`
      : patient.family === 0 ? "Reported family history: Nahi" : "Family history: Pata nahi";
    const notes = dietContext(patient);
    return `<strong>${escapeHTML(patient.name)} ka context</strong><br>Location: ${location} (sirf context; review flags ko change nahi karta).<br>${family}${patient.familyHistoryDetails && patient.family !== 1 ? `<br>Family-history detail: ${escapeHTML(patient.familyHistoryDetails)}` : ""}<br>${diet.length ? diet.join("<br>") : "Diet details nahi diye gaye."}<br><br>${notes.length ? notes.map(escapeHTML).join("<br>") : "Diet aur biomarker details se koi extra connection summary available nahi hai."}<br><br>Yeh self-reported context hai, diagnosis ya validated risk score nahi.`;
  }
  if (normalized.includes("summarize") || normalized.includes("summary") || normalized.includes("tell me about") || normalized.includes("batao") || normalized.includes("samjhao") || normalized.includes("ke baare mein") || mentionedPatient) {
    const firstRecordRequested = normalized.includes("first patient") || normalized.includes("first record") || normalized.includes("pehle patient");
    const target = patient || (firstRecordRequested ? patients[0] : null);
    if (!target) return `Kis patient ka summary chahiye? Unka poora naam ya ID likhein.`;
    return summarizeAgentPatient(target);
  }
  if (normalized.includes("today") || normalized.includes("priorit") || normalized.includes("aaj") || normalized.includes("pehle kisko") || normalized.includes("review karna")) {
    const priorities = patients.filter((record) => analyzePatient(record).length > 0)
      .sort((a, b) => analyzePatient(b).length - analyzePatient(a).length).slice(0, 5);
    if (!priorities.length) return `Abhi available records mein configured review flags nahi hain. Yeh emergency triage ya zero-risk ka proof nahi hai.`;
    return `<strong>Review ke liye records</strong><br>${priorities.map((record) =>
      `${escapeHTML(record.name)} — ${escapeHTML(hinglishFlagName(analyzePatient(record)[0].name))}`
    ).join("<br>")}<br><br>Yeh data-review aid hai, clinical urgency ranking nahi.`;
  }
  if (normalized.includes("plan") || normalized.includes("checklist") || normalized.includes("draft") || normalized.includes("yojana") || normalized.includes("check list")) {
    const target = patient || patients[0];
    if (!target) return `Abhi is account ke liye patient records available nahi hain. Authorized doctor account se dataset load karein, phir main review checklist bana sakti hoon.`;
    const factors = analyzePatient(target);
    const priority = factors.slice(0, 3).map((factor) => escapeHTML(hinglishFlagName(factor.name))).join(", ") || "available preventive-health information";
    return `<strong>${escapeHTML(target.name)} ke liye draft review checklist</strong><br>1. Measurements confirm karke ${priority} review karein.<br>2. Relevant history, medicines, tobacco use aur missing fields check karein.<br>3. Symptoms aur clinical context ke saath results samjhein.<br>4. Responsible clinician ke saath follow-up decide karein.<br><br>Yeh clinician review ke liye draft hai, diagnosis ya treatment plan nahi.`;
  }
  if (normalized.includes("troponin")) {
    return `Troponin blood test heart muscle injury ka sanket de sakta hai. Clinician ise symptoms, ECG aur kabhi repeat tests ke saath interpret karte hain. Yeh future heart disease ka standalone test nahi hai. Naye ya severe symptoms hon to urgent medical help lein.`;
  }
  if (normalized.includes("heart failure")) {
    return `Heart failure mein heart body ki zaroorat ke mutabik blood fill ya pump nahi kar pata. Saans phoolna, swelling aur thakaan ke kai causes ho sakte hain; clinician examination, blood tests ya echocardiogram jaise tests kar sakte hain.`;
  }
  if (normalized.includes("coronary") || normalized.includes("artery disease")) {
    return `Coronary artery disease heart ko blood dene wali vessels ko affect karti hai. Blood pressure, cholesterol, diabetes, tobacco use, umar, kidney disease aur family history matter kar sakte hain. Diagnosis ke liye symptoms aur medical history clinician assess karte hain; spreadsheet se diagnosis nahi hota.`;
  }
  if (normalized.includes("arrhythmia") || normalized.includes("rhythm")) {
    return `Arrhythmia ka matlab heart rhythm ka abnormal hona hai. Palpitations, chakkar, behoshi aur saans phoolne ke alag causes ho sakte hain; clinician ECG ya rhythm monitor suggest kar sakte hain.`;
  }
  if (normalized.includes("prevent") || normalized.includes("management") || normalized.includes("bachav") || normalized.includes("kaise control")) {
    return `Clinician se blood pressure, cholesterol, diabetes care, tobacco chhodne, physical activity, khaane ke pattern, sleep aur prescribed treatment ke baare mein baat kar sakte hain. Sahi approach health history par depend karti hai; main dawa prescribe nahi karti.`;
  }
  if (normalized.includes("heart disease") || normalized.includes("heart attack") || normalized.includes("dil ki bimari") || normalized.includes("heart ki bimari")) {
    return `Heart disease mein kai alag conditions aati hain. Symptoms, risk factors aur tests alag ho sakte hain; koi ek biomarker ya demographic profile diagnosis confirm nahi karta. Main kisi specific condition ya dataset ke review flags samjha sakti hoon.`;
  }
  if (normalized.includes("explain") || normalized.includes("what is") || normalized.includes("meaning") || normalized.includes("stands for") || normalized.includes("kya hota") || normalized.includes("matlab") || normalized.includes("samjhao")) {
    const definitions = [
      [/blood pressure|\bbp\b/, "Blood pressure arteries mein blood ka pressure hota hai, jo systolic/diastolic format mein likha jaata hai."],
      [/ldl/, "LDL cholesterol blood mein cholesterol ka ek type hai. Iska matlab overall health aur doosre risk factors ke context mein samjha jaata hai."],
      [/\bhdl\b/, "HDL cholesterol ka ek aur measure hai. Sirf ek HDL value se overall heart-health risk decide nahi hota."],
      [/hba1c|a1c/, "HbA1c pichhle kuch mahino ke average blood glucose ka estimate deta hai. Clinician history aur relevant guidelines ke saath interpret karte hain."],
      [/glucose|blood sugar|\bsugar\b/, "Blood glucose test ke waqt blood mein sugar ki quantity hoti hai. Fasting status aur doosra context interpretation ko affect karte hain."],
      [/triglyceride/, "Triglycerides blood mein fat ka ek type hain. Result ko full lipid panel aur clinical context ke saath samjha jaata hai."],
      [/bmi|body mass index/, "BMI height aur weight par based screening measure hai. Yeh body composition ko directly measure ya health diagnose nahi karta."]
    ];
    const definition = definitions.find(([pattern]) => pattern.test(normalized));
    if (definition) return `${definition[1]} Patient ka naam ya ID denge to main authorized record mein available value dikha sakti hoon.`;
  }
  if ((normalized.includes("risk") || normalized.includes("jokhim")) && (normalized.includes("my") || normalized.includes("mera") || normalized.includes("meri") || normalized.includes("chance") || normalized.includes("probability") || normalized.includes("kitna"))) {
    return `Main kisi individual ka heart disease hone ka chance estimate nahi kar sakti. Yeh prototype simple review rules use karta hai, validated risk model nahi. Clinician proper history aur validated tools se personal risk assess kar sakte hain.`;
  }
  if (normalized.includes("biomarker") || normalized.includes("flag") || normalized.includes("nishan")) {
    const flagged = patients.filter((record) => analyzePatient(record).length > 0);
    return flagged.length
      ? `${flagged.length} authorized record${flagged.length === 1 ? "" : "s"} mein configured review flags mile. “Sabse zyada review flags kis record mein hain?” poochkar list dekhein. Yeh review prompts hain, diagnosis nahi.`
      : `Available records mein configured biomarker flags nahi mile. Missing measurements unknown hain, normal nahi maane jaate.`;
  }
  if (asksAboutMetric && !patient) return `Kis patient ki value chahiye? Patient ka poora naam ya ID batayein.`;
  return `Main aapka sawaal poori tarah samajh nahi paayi. Patient ka naam/ID, review flags, missing details, ya blood pressure, LDL aur HbA1c jaise term ke baare mein pooch sakte hain.`;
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
  if (window.speechSynthesis) window.speechSynthesis.cancel();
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

  window.setTimeout(() => {
    typing.remove();
    addAgentMessage(generateAgentReply(query), "assistant", true);
  }, 650);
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
    speechRecognition.lang = "hi-IN";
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
  else feedback.textContent = "Hinglish mein bolne ke liye mic dabayein; meri female awaaz speaker se chalu karein.";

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
      if (!preferredAssistantVoice) {
        feedback.textContent = "Pehchani hui female Hindi voice nahi mili. Device/browser settings mein female Hindi voice enable karein.";
        return;
      }
    }
    spokenRepliesEnabled = !spokenRepliesEnabled;
    outputButton.setAttribute("aria-pressed", String(spokenRepliesEnabled));
    outputButton.setAttribute("aria-label", spokenRepliesEnabled ? "Meri female awaaz band karein" : "Meri female awaaz chalu karein");
    outputButton.title = spokenRepliesEnabled ? "Meri female awaaz band karein" : "Meri female awaaz chalu karein";
    if (spokenRepliesEnabled) {
      feedback.textContent = "Meri female awaaz chalu hai. Band karne ke liye speaker dobara dabayein.";
      const previousReply = Array.from(document.querySelectorAll(".agent-message.assistant p"))
        .filter((paragraph) => !paragraph.classList.contains("typing")).pop();
      if (previousReply) speakAgentText(previousReply.innerText);
    } else {
      window.speechSynthesis.cancel();
      feedback.textContent = "Awaaz mein jawab band hain.";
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
      : "Draft a review plan";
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

document.getElementById("riskProfileForm").addEventListener("submit", (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const formData = new FormData(form);
  const profile = { name: String(formData.get("name") || "").trim() };
  conditionMarkerFields.forEach(({ key }) => {
    const rawValue = String(formData.get(key) || "").trim();
    profile[key] = rawValue ? Number(rawValue) : null;
  });
  const hasMeasurements = conditionMarkerFields.some(({ key }) => Number.isFinite(profile[key]));
  const status = document.getElementById("riskProfileStatus");
  if (!profile.name) {
    status.textContent = "Enter a patient name.";
    return;
  }
  if (!hasMeasurements) {
    status.textContent = "Enter at least one numeric health measurement to compare.";
    return;
  }

  manualRiskProfile = profile;
  status.textContent = `Showing a descriptive comparison with ${patients.length.toLocaleString()} loaded records.`;
  renderRiskDashboard(profile);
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
