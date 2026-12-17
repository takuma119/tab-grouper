const DEFAULT_SETTINGS = {
  autoGroupEnabled: true,
  taskGroupEnabled: true,
  newTabJoinGroup: false,
  freeSameSiteGroupEnabled: true,
  restoreTopicOnManualGroup: true,
  theme: "light", // "light" | "dark"
  lang: "ja",     // "ja" | "en"
  excludeDomains: [
    "docs.google.com",
    "calendar.google.com",
    "mail.google.com",
    "drive.google.com",
    "notion.so"
  ]
};

const I18N = {
  ja: {
    themeBtnToDark: "🌙 Dark",
    themeBtnToLight: "☀️ Light",
    langBtn: "EN",
    groupNow: "今すぐタブを整理する",
    ungroupAll: "全グループ解除",
    closeGroup: "今のグループ削除",
    shortcutHint: "グループ削除ショートカット: <kbd>Alt</kbd> + <kbd>Shift</kbd> + <kbd>W</kbd>",
    autoGroupLabel: "開いたタブのリアルタイム自動整理",
    autoGroupDesc: "OFFにすると自動ではまとめず、上のボタンを押した時だけ整理します。",
    taskGroupLabel: "検索から開いたページを話題ごとにまとめる",
    taskGroupDesc: "検索からリンクで飛んだ別サイトやグループ内のリンクを1つの作業グループに維持します。",
    restoreTopicLabel: "解除後も手動整理で話題（タスク）を復元する",
    restoreTopicDesc: "ON: 全グループ解除後に「今すぐタブを整理する」を押すと、元の話題グループに戻します。",
    newTabJoinLabel: "Ctrl+T で開いた新しいタブも今のグループに入れる",
    newTabJoinDesc: "OFF: Ctrl+T はグループ外にフリーで開き、グループ内の「＋」操作時のみグループ内に追加します",
    freeSiteGroupLabel: "フリーな単独タブを同じサイトごとにまとめる",
    freeSiteGroupDesc: "話題に属さない単独タブ（Gemini・YouTube・記事等）を同じドメインごとに集約します。",
    excludeDomainsLabel: "グループ化しない除外ドメイン",
    domainPlaceholder: "例: notion.so または URLを貼付",
    addBtn: "追加",
    removeTitle: "削除",
    savedToast: "設定を保存しました",
    invalidDomainToast: "有効なドメインを入力してください",
    organizingStatus: "整理中...",
    organizedCount: (n) => `${n} 件のグループを作成・統合しました`,
    nothingToGroup: "まとめられるタブはありませんでした",
    retryStatus: "再試行してください（拡張機能を更新後に反映されます）",
    ungroupedCount: (n) => `${n} 個のタブのグループを解除しました`,
    noGroupToUngroup: "解除対象のグループはありません",
    notInGroup: "現在のタブはグループに入っていません"
  },
  en: {
    themeBtnToDark: "🌙 Dark",
    themeBtnToLight: "☀️ Light",
    langBtn: "日本語",
    groupNow: "Organize Tabs Now",
    ungroupAll: "Ungroup All",
    closeGroup: "Close Group",
    shortcutHint: "Close group shortcut: <kbd>Alt</kbd> + <kbd>Shift</kbd> + <kbd>W</kbd>",
    autoGroupLabel: "Real-time Auto Organization",
    autoGroupDesc: "When OFF, tabs are only organized when you click the button above.",
    taskGroupLabel: "Group Search Results by Topic",
    taskGroupDesc: "Keeps links from search results and tabs opened inside a group within the same task group.",
    restoreTopicLabel: "Restore Topics on Manual Organize After Ungroup",
    restoreTopicDesc: "When ON, clicking Organize Tabs Now after Ungroup All restores previous topic groups.",
    newTabJoinLabel: "Put New Tabs (Ctrl+T) Into Current Group",
    newTabJoinDesc: "When OFF, Ctrl+T opens a free tab outside groups; use the group's + button to add inside.",
    freeSiteGroupLabel: "Group Free Standalone Tabs by Same Site",
    freeSiteGroupDesc: "Groups ungrouped standalone tabs (Gemini, YouTube, articles, etc.) by domain.",
    excludeDomainsLabel: "Excluded Domains",
    domainPlaceholder: "e.g. notion.so or paste a URL",
    addBtn: "Add",
    removeTitle: "Remove",
    savedToast: "Settings saved",
    invalidDomainToast: "Please enter a valid domain",
    organizingStatus: "Organizing...",
    organizedCount: (n) => `Created or merged ${n} group(s)`,
    nothingToGroup: "No tabs eligible for grouping",
    retryStatus: "Please try again (reload extension if needed)",
    ungroupedCount: (n) => `Ungrouped ${n} tab(s)`,
    noGroupToUngroup: "No tab groups to ungroup",
    notInGroup: "Current tab is not in a group"
  }
};

let currentSettings = { ...DEFAULT_SETTINGS };
let toastTimer = null;

function t(key, ...args) {
  const dict = I18N[currentSettings.lang] || I18N.ja;
  const val = dict[key] !== undefined ? dict[key] : I18N.ja[key];
  return typeof val === "function" ? val(...args) : val;
}

function showSaveToast(msg = t("savedToast")) {
  const toast = document.getElementById("saveToast");
  toast.textContent = msg;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast.textContent = "";
  }, 1800);
}

function normalizeDomain(input) {
  const trimmed = input.trim().toLowerCase();
  if (!trimmed) return "";
  try {
    const withProtocol = trimmed.startsWith("http") ? trimmed : `https://${trimmed}`;
    const hostname = new URL(withProtocol).hostname.replace(/^www\./, "");
    return hostname.includes(".") ? hostname : "";
  } catch {
    return "";
  }
}

async function saveSettings() {
  await chrome.storage.sync.set({ userSettings: currentSettings });
  showSaveToast();
}

function applyThemeAndLang() {
  const isDark = currentSettings.theme === "dark";
  document.body.classList.toggle("dark", isDark);
  document.documentElement.lang = currentSettings.lang === "en" ? "en" : "ja";

  const themeBtn = document.getElementById("themeToggleBtn");
  const langBtn = document.getElementById("langToggleBtn");
  themeBtn.textContent = isDark ? t("themeBtnToLight") : t("themeBtnToDark");
  langBtn.textContent = t("langBtn");

  document.getElementById("groupSimilarBtn").textContent = t("groupNow");
  document.getElementById("ungroupAllBtn").textContent = t("ungroupAll");
  document.getElementById("closeGroupBtn").textContent = t("closeGroup");
  document.getElementById("shortcutHint").innerHTML = t("shortcutHint");

  document.getElementById("autoGroupLabel").textContent = t("autoGroupLabel");
  document.getElementById("autoGroupDesc").textContent = t("autoGroupDesc");
  document.getElementById("taskGroupLabel").textContent = t("taskGroupLabel");
  document.getElementById("taskGroupDesc").textContent = t("taskGroupDesc");
  document.getElementById("restoreTopicLabel").textContent = t("restoreTopicLabel");
  document.getElementById("restoreTopicDesc").textContent = t("restoreTopicDesc");
  document.getElementById("newTabJoinLabel").textContent = t("newTabJoinLabel");
  document.getElementById("newTabJoinDesc").textContent = t("newTabJoinDesc");
  document.getElementById("freeSiteGroupLabel").textContent = t("freeSiteGroupLabel");
  document.getElementById("freeSiteGroupDesc").textContent = t("freeSiteGroupDesc");

  document.getElementById("excludeDomainsLabel").textContent = t("excludeDomainsLabel");
  document.getElementById("domainInput").placeholder = t("domainPlaceholder");
  document.getElementById("addDomainBtn").textContent = t("addBtn");

  renderDomainList();
}

function sendMessageSafe(payload, timeoutMs = 3500) {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve({ ok: false, timeout: true });
      }
    }, timeoutMs);

    chrome.runtime.sendMessage(payload, (response) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (chrome.runtime.lastError) {
        resolve({ ok: false, error: chrome.runtime.lastError.message });
      } else {
        resolve(response || { ok: false });
      }
    });
  });
}

function updateSubSettingState() {
  const taskRow = document.getElementById("taskGroupRow");
  const newTabRow = document.getElementById("newTabJoinRow");
  const freeSiteRow = document.getElementById("freeSiteGroupRow");

  if (currentSettings.autoGroupEnabled) {
    taskRow.classList.remove("disabled");
    newTabRow.classList.remove("disabled");
    freeSiteRow.classList.remove("disabled");
  } else {
    taskRow.classList.add("disabled");
    newTabRow.classList.add("disabled");
    freeSiteRow.classList.add("disabled");
  }
}

function renderDomainList() {
  const listEl = document.getElementById("domainList");
  listEl.innerHTML = "";

  for (const domain of currentSettings.excludeDomains) {
    const chip = document.createElement("span");
    chip.className = "domain-chip";
    chip.textContent = domain;

    const removeBtn = document.createElement("button");
    removeBtn.textContent = "×";
    removeBtn.title = t("removeTitle");
    removeBtn.addEventListener("click", async () => {
      currentSettings.excludeDomains = currentSettings.excludeDomains.filter((d) => d !== domain);
      renderDomainList();
      await saveSettings();
    });

    chip.appendChild(removeBtn);
    listEl.appendChild(chip);
  }
}

async function init() {
  const data = await chrome.storage.sync.get("userSettings");
  if (data.userSettings) {
    currentSettings = { ...DEFAULT_SETTINGS, ...data.userSettings };
  }

  const autoToggle = document.getElementById("autoGroupToggle");
  const taskToggle = document.getElementById("taskGroupToggle");
  const restoreTopicToggle = document.getElementById("restoreTopicToggle");
  const newTabJoinToggle = document.getElementById("newTabJoinToggle");
  const freeSiteToggle = document.getElementById("freeSiteGroupToggle");

  autoToggle.checked = currentSettings.autoGroupEnabled;
  taskToggle.checked = currentSettings.taskGroupEnabled;
  restoreTopicToggle.checked = currentSettings.restoreTopicOnManualGroup !== false;
  newTabJoinToggle.checked = Boolean(currentSettings.newTabJoinGroup);
  freeSiteToggle.checked = currentSettings.freeSameSiteGroupEnabled;

  applyThemeAndLang();
  updateSubSettingState();

  document.getElementById("themeToggleBtn").addEventListener("click", async () => {
    currentSettings.theme = currentSettings.theme === "dark" ? "light" : "dark";
    applyThemeAndLang();
    await saveSettings();
  });

  document.getElementById("langToggleBtn").addEventListener("click", async () => {
    currentSettings.lang = currentSettings.lang === "en" ? "ja" : "en";
    applyThemeAndLang();
    await saveSettings();
  });

  autoToggle.addEventListener("change", async () => {
    currentSettings.autoGroupEnabled = autoToggle.checked;
    updateSubSettingState();
    await saveSettings();
  });

  taskToggle.addEventListener("change", async () => {
    currentSettings.taskGroupEnabled = taskToggle.checked;
    await saveSettings();
  });

  restoreTopicToggle.addEventListener("change", async () => {
    currentSettings.restoreTopicOnManualGroup = restoreTopicToggle.checked;
    await saveSettings();
  });

  newTabJoinToggle.addEventListener("change", async () => {
    currentSettings.newTabJoinGroup = newTabJoinToggle.checked;
    await saveSettings();
  });

  freeSiteToggle.addEventListener("change", async () => {
    currentSettings.freeSameSiteGroupEnabled = freeSiteToggle.checked;
    await saveSettings();
  });

  const domainInput = document.getElementById("domainInput");
  const handleAddDomain = async () => {
    const normalized = normalizeDomain(domainInput.value);
    if (!normalized) {
      showSaveToast(t("invalidDomainToast"));
      return;
    }
    if (!currentSettings.excludeDomains.includes(normalized)) {
      currentSettings.excludeDomains.push(normalized);
      renderDomainList();
      await saveSettings();
    }
    domainInput.value = "";
  };

  document.getElementById("addDomainBtn").addEventListener("click", handleAddDomain);
  domainInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") handleAddDomain();
  });

  const statusEl = document.getElementById("actionStatus");
  const organizeBtn = document.getElementById("groupSimilarBtn");

  organizeBtn.addEventListener("click", async () => {
    organizeBtn.disabled = true;
    statusEl.textContent = t("organizingStatus");
    try {
      const response = await sendMessageSafe({ action: "GROUP_SIMILAR_TABS" });
      if (response.ok && response.createdCount > 0) {
        statusEl.textContent = t("organizedCount", response.createdCount);
      } else if (response.ok) {
        statusEl.textContent = t("nothingToGroup");
      } else {
        statusEl.textContent = t("retryStatus");
      }
    } finally {
      organizeBtn.disabled = false;
    }
  });

  document.getElementById("ungroupAllBtn").addEventListener("click", async () => {
    const response = await sendMessageSafe({ action: "UNGROUP_ALL_TABS" });
    if (response.ok && response.ungroupedCount > 0) {
      statusEl.textContent = t("ungroupedCount", response.ungroupedCount);
    } else {
      statusEl.textContent = t("noGroupToUngroup");
    }
  });

  document.getElementById("closeGroupBtn").addEventListener("click", async () => {
    const response = await sendMessageSafe({ action: "CLOSE_CURRENT_GROUP" });
    if (!response.ok || response.closedCount === 0) {
      statusEl.textContent = t("notInGroup");
    }
  });
}

init();