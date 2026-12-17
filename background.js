const DEFAULT_SETTINGS = {
  autoGroupEnabled: true,
  taskGroupEnabled: true,
  newTabJoinGroup: false,
  freeSameSiteGroupEnabled: true,
  restoreTopicOnManualGroup: true,
  excludeDomains: [
    "docs.google.com",
    "calendar.google.com",
    "mail.google.com",
    "drive.google.com",
    "notion.so"
  ]
};

const KNOWN_SITE_NAMES = {
  "gemini.google.com": "Gemini",
  "aistudio.google.com": "AI Studio",
  "notebooklm.google.com": "NotebookLM",
  "chatgpt.com": "ChatGPT",
  "chat.openai.com": "ChatGPT",
  "claude.ai": "Claude",
  "perplexity.ai": "Perplexity",
  "copilot.microsoft.com": "Copilot",
  "youtube.com": "YouTube",
  "amazon.co.jp": "Amazon",
  "amazon.com": "Amazon",
  "github.com": "GitHub",
  "qiita.com": "Qiita",
  "zenn.dev": "Zenn",
  "x.com": "X",
  "twitter.com": "X",
  "ja.wikipedia.org": "Wikipedia",
  "en.wikipedia.org": "Wikipedia"
};

const GROUP_COLORS = ["blue", "cyan", "green", "yellow", "orange", "pink", "purple"];

// メモリキャッシュ
let settingsCache = null;
const tabMetaMap = new Map();
let hydrated = false;
let persistTimer = null;

// ウィンドウごとの直列実行キュー＆デバウンスタイマー
const windowQueues = new Map();
const windowTimers = new Map();

function enqueueWindowTask(windowId, taskFn) {
  const prev = windowQueues.get(windowId) || Promise.resolve();
  const next = prev.then(taskFn).catch(() => {});
  windowQueues.set(windowId, next);
  return next;
}

async function getSettings() {
  if (settingsCache) return settingsCache;
  const data = await chrome.storage.sync.get("userSettings");
  settingsCache = { ...DEFAULT_SETTINGS, ...(data.userSettings || {}) };
  return settingsCache;
}

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === "sync" && changes.userSettings) {
    settingsCache = { ...DEFAULT_SETTINGS, ...(changes.userSettings.newValue || {}) };
  }
});

async function ensureHydrated() {
  if (hydrated) return;
  hydrated = true;
  try {
    const data = await chrome.storage.session.get("tabMeta");
    const raw = data.tabMeta || {};
    for (const [idStr, meta] of Object.entries(raw)) {
      tabMetaMap.set(Number(idStr), meta);
    }
  } catch {}
}

function schedulePersist() {
  clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    const obj = Object.fromEntries(tabMetaMap.entries());
    chrome.storage.session.set({ tabMeta: obj }).catch(() => {});
  }, 250);
}

function getOrCreateMeta(tabId, isGrouped = false) {
  let meta = tabMetaMap.get(tabId);
  if (!meta) {
    meta = {
      topic: null,
      savedTopic: null,
      isTaskTab: isGrouped,
      openerTabId: null,
      pendingInherit: false,
      deferredUntilNewTab: false
    };
    tabMetaMap.set(tabId, meta);
  }
  return meta;
}

function getTabUrl(tab) {
  return tab?.url || tab?.pendingUrl || "";
}

function getBaseHost(urlStr) {
  if (!urlStr || !urlStr.startsWith("http")) return "";
  try {
    return new URL(urlStr).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return "";
  }
}

function isExplicitNewTabUrl(urlStr) {
  if (!urlStr) return false;
  const lower = urlStr.toLowerCase();
  return (
    lower === "about:newtab" ||
    lower.startsWith("edge://newtab") ||
    lower.startsWith("chrome://newtab")
  );
}

function isUnresolvedBlankUrl(urlStr) {
  if (!urlStr) return true;
  return urlStr.toLowerCase() === "about:blank";
}

function isExcludedUrl(urlStr, settings) {
  const host = getBaseHost(urlStr);
  if (!host) return false;
  return settings.excludeDomains.some(
    (domain) => host === domain || host.endsWith(`.${domain}`)
  );
}

function isTabExcluded(tab, settings) {
  if (tab.pinned) return true;
  return isExcludedUrl(getTabUrl(tab), settings);
}

function formatDomainGroupTitle(host) {
  if (!host) return "Group";
  if (KNOWN_SITE_NAMES[host]) return KNOWN_SITE_NAMES[host];
  const cleaned = host
    .replace(/^(www|ja|en|m|jp)\./, "")
    .replace(/\.(co\.jp|ne\.jp|or\.jp|ac\.jp|go\.jp|com|jp|dev|so|ai|org|net|io|app)$/, "");
  return (cleaned || host).slice(0, 20);
}

function extractSearchTopic(urlStr) {
  if (!urlStr || !urlStr.startsWith("http")) return null;
  try {
    const url = new URL(urlStr);
    const host = url.hostname;

    if ((host.includes("google.") || host.includes("bing.com") || host.includes("duckduckgo.com")) && url.pathname.includes("/search")) {
      return url.searchParams.get("q");
    }
    if (host.includes("search.yahoo.co.jp")) {
      return url.searchParams.get("p");
    }
    if (host.includes("amazon.") && (url.pathname.includes("/s") || url.searchParams.has("k"))) {
      return url.searchParams.get("k") || url.searchParams.get("field-keywords");
    }
    if (host.includes("youtube.com") && url.pathname.includes("/results")) {
      return url.searchParams.get("search_query");
    }
  } catch {
    return null;
  }
  return null;
}

function hasTopicOverlap(oldTopic, newTopic) {
  if (!oldTopic || !newTopic) return false;
  const a = oldTopic.trim().toLowerCase();
  const b = newTopic.trim().toLowerCase();
  if (a === b || a.includes(b) || b.includes(a)) return true;

  const tokensA = a.split(/[\s ・,、。/／\-_|]+/).filter((w) => w.length >= 2);
  const tokensB = new Set(b.split(/[\s ・,、。/／\-_|]+/).filter((w) => w.length >= 2));
  return tokensA.some((t) => tokensB.has(t));
}

function pickColor(label) {
  let hash = 0;
  for (let i = 0; i < label.length; i++) {
    hash = label.charCodeAt(i) + ((hash << 5) - hash);
  }
  return GROUP_COLORS[Math.abs(hash) % GROUP_COLORS.length];
}

// グループ内メンバーからトピックを継承
async function inheritGroupTopicFromSiblings(tab, meta) {
  if (tab.groupId === chrome.tabGroups.TAB_GROUP_ID_NONE) return;
  try {
    const siblings = await chrome.tabs.query({ windowId: tab.windowId, groupId: tab.groupId });
    const withTopic = siblings.find((t) => t.id !== tab.id && tabMetaMap.get(t.id)?.topic);
    if (withTopic) {
      meta.topic = tabMetaMap.get(withTopic.id).topic;
    }
  } catch {}
}

// 親タブからの話題・グループ引き継ぎを解決（URL確定後に実行）
async function resolvePendingInheritance(tab, meta, settings) {
  if (!meta.pendingInherit || !meta.openerTabId) return;

  const url = getTabUrl(tab);
  if (isUnresolvedBlankUrl(url)) return;

  meta.pendingInherit = false;
  if (isExplicitNewTabUrl(url) || isExcludedUrl(url, settings)) return;

  try {
    const parentTab = await chrome.tabs.get(meta.openerTabId);
    if (isTabExcluded(parentTab, settings)) return;
    const parentMeta = getOrCreateMeta(parentTab.id, parentTab.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE);

    const parentSearchTopic = extractSearchTopic(getTabUrl(parentTab));
    const activeParentTopic = parentMeta.topic || (!parentMeta.deferredUntilNewTab ? parentMeta.savedTopic : null);

    if (parentTab.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE) {
      meta.isTaskTab = true;
      meta.topic = activeParentTopic || parentSearchTopic;
      if (tab.groupId === chrome.tabGroups.TAB_GROUP_ID_NONE && settings.autoGroupEnabled && settings.taskGroupEnabled) {
        await chrome.tabs.group({ groupId: parentTab.groupId, tabIds: [tab.id] }).catch(() => {});
      }
    } else if (settings.autoGroupEnabled && settings.taskGroupEnabled && (parentSearchTopic || activeParentTopic)) {
      const topic = parentSearchTopic || activeParentTopic;
      parentMeta.topic = topic;
      parentMeta.savedTopic = null;
      parentMeta.isTaskTab = true;
      parentMeta.deferredUntilNewTab = false;
      meta.topic = topic;
      meta.isTaskTab = true;
    }
  } catch {}
}

// 既存グループから「サイト別グループ（ホスト名 → グループID）」を構築
function buildSiteGroupMap(allTabs, existingGroups) {
  const siteGroupsByHost = new Map();
  for (const grp of existingGroups) {
    const members = allTabs.filter((t) => t.groupId === grp.id);
    if (members.length === 0) continue;

    const firstHost = getBaseHost(getTabUrl(members[0]));
    if (!firstHost) continue;

    const allSameHost = members.every((m) => getBaseHost(getTabUrl(m)) === firstHost);
    if (!allSameHost) continue;

    const expectedSiteTitle = formatDomainGroupTitle(firstHost).toLowerCase();
    if (grp.title && grp.title.toLowerCase() === expectedSiteTitle) {
      siteGroupsByHost.set(firstHost, grp.id);
      continue;
    }

    const hasTask = members.some((m) => {
      const meta = tabMetaMap.get(m.id);
      return meta && (meta.isTaskTab || meta.topic);
    });
    if (!hasTask) {
      siteGroupsByHost.set(firstHost, grp.id);
    }
  }
  return siteGroupsByHost;
}

// ウィンドウ内のタブを一括整理
async function organizeWindowTabs(windowId, isManual = false, triggerTabId = null) {
  const settings = await getSettings();
  await ensureHydrated();

  if (!isManual && !settings.autoGroupEnabled) return 0;

  let allTabs;
  let existingGroups;
  try {
    [allTabs, existingGroups] = await Promise.all([
      chrome.tabs.query({ windowId }),
      chrome.tabGroups.query({ windowId })
    ]);
  } catch {
    return 0;
  }

  let createdOrMerged = 0;
  const runTaskGroup = isManual || settings.taskGroupEnabled;
  const runFreeSiteGroup = isManual || settings.freeSameSiteGroupEnabled;

  const triggerTab = triggerTabId !== null ? allTabs.find((t) => t.id === triggerTabId) : null;
  const triggerHost = triggerTab ? getBaseHost(getTabUrl(triggerTab)) : "";

  for (const tab of allTabs) {
    const isGrouped = tab.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE;
    const meta = getOrCreateMeta(tab.id, isGrouped);

    if (meta.pendingInherit) {
      await resolvePendingInheritance(tab, meta, settings);
    }

    // 手動整理ボタン押下時：設定がONなら退避していた話題（savedTopic）を復元する
    if (isManual) {
      if (!meta.topic && meta.savedTopic && settings.restoreTopicOnManualGroup && !isTabExcluded(tab, settings)) {
        meta.topic = meta.savedTopic;
        meta.isTaskTab = true;
      }
      meta.savedTopic = null;
      meta.deferredUntilNewTab = false;
    }

    if (!isGrouped && !meta.topic) {
      meta.isTaskTab = false;
    }
  }

  // 1. タスク（話題）ごとの一括グループ化
  if (runTaskGroup) {
    const topicBuckets = new Map();

    for (const tab of allTabs) {
      const meta = getOrCreateMeta(tab.id, tab.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE);
      if (isTabExcluded(tab, settings)) continue;

      const url = getTabUrl(tab);
      const searchTopic = extractSearchTopic(url);
      if (searchTopic && tab.groupId === chrome.tabGroups.TAB_GROUP_ID_NONE && !meta.deferredUntilNewTab) {
        meta.topic = searchTopic;
        meta.isTaskTab = true;
      }

      if (meta.topic) {
        if (!topicBuckets.has(meta.topic)) topicBuckets.set(meta.topic, []);
        topicBuckets.get(meta.topic).push(tab);
      }
    }

    for (const [topic, members] of topicBuckets.entries()) {
      if (members.length < 2) continue;

      if (!isManual) {
        const hasActiveNewMember = members.some((m) => {
          const meta = tabMetaMap.get(m.id);
          return meta && !meta.deferredUntilNewTab;
        });
        if (!hasActiveNewMember) continue;
      }

      const groupedTab = members.find((t) => t.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE);
      const ungroupedIds = members
        .filter((t) => t.groupId === chrome.tabGroups.TAB_GROUP_ID_NONE)
        .map((t) => t.id);

      if (ungroupedIds.length === 0) continue;

      try {
        if (groupedTab) {
          await chrome.tabs.group({ groupId: groupedTab.groupId, tabIds: ungroupedIds });
        } else {
          const groupId = await chrome.tabs.group({
            createProperties: { windowId },
            tabIds: members.map((t) => t.id)
          });
          await chrome.tabGroups.update(groupId, {
            title: topic.slice(0, 25),
            color: pickColor(topic)
          });
        }
        for (const m of members) {
          const meta = tabMetaMap.get(m.id);
          if (meta) {
            meta.deferredUntilNewTab = false;
            meta.savedTopic = null;
          }
        }
        createdOrMerged++;
      } catch {}
    }
  }

  // 2. 「検索タブ1つ ＋ 単独サイト1タブ」のみのグループで、すでに同サイトグループがあれば検索タブを削除して合流
  if (runTaskGroup && runFreeSiteGroup) {
    const currentTabs = await chrome.tabs.query({ windowId });
    const currentGroups = await chrome.tabGroups.query({ windowId });
    const siteGroupsByHost = buildSiteGroupMap(currentTabs, currentGroups);

    for (const grp of currentGroups) {
      const members = currentTabs.filter((t) => t.groupId === grp.id);
      if (members.length !== 2) continue;

      const searchTabs = members.filter((m) => Boolean(extractSearchTopic(getTabUrl(m))));
      const normalTabs = members.filter((m) => !extractSearchTopic(getTabUrl(m)));
      if (searchTabs.length !== 1 || normalTabs.length !== 1) continue;

      const searchTab = searchTabs[0];
      const targetTab = normalTabs[0];
      const targetHost = getBaseHost(getTabUrl(targetTab));
      if (!targetHost) continue;

      if (isTabExcluded(targetTab, settings)) continue;
      const targetMeta = getOrCreateMeta(targetTab.id, false);

      const destGroupId = siteGroupsByHost.get(targetHost);
      if (destGroupId !== undefined && destGroupId !== grp.id) {
        try {
          targetMeta.topic = null;
          targetMeta.savedTopic = null;
          targetMeta.isTaskTab = false;
          targetMeta.deferredUntilNewTab = false;
          await chrome.tabs.group({ groupId: destGroupId, tabIds: [targetTab.id] });
          tabMetaMap.delete(searchTab.id);
          await chrome.tabs.remove(searchTab.id);
          createdOrMerged++;
        } catch {}
      }
    }
  }

  // 3. フリーの単独タブを同じサイト（全ドメイン対象・会話中Gemini等の動的タイトル対応）で一括グループ化
  if (runFreeSiteGroup) {
    const refreshedTabs = await chrome.tabs.query({ windowId });
    const refreshedGroups = await chrome.tabGroups.query({ windowId });
    const siteGroupsByHost = buildSiteGroupMap(refreshedTabs, refreshedGroups);

    const freeBuckets = new Map();
    for (const tab of refreshedTabs) {
      if (tab.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE) continue;
      const url = getTabUrl(tab);
      const host = getBaseHost(url);
      if (!host) continue;

      if (isTabExcluded(tab, settings)) continue;
      const meta = getOrCreateMeta(tab.id, false);
      if (meta.topic) continue;
      if (extractSearchTopic(url)) continue;

      if (!freeBuckets.has(host)) freeBuckets.set(host, []);
      freeBuckets.get(host).push(tab);
    }

    for (const [host, freeTabs] of freeBuckets.entries()) {
      if (!isManual) {
        const hasNewUnDeferredTab = freeTabs.some((t) => {
          const meta = tabMetaMap.get(t.id);
          return meta && !meta.deferredUntilNewTab;
        });
        const isTriggeredHost = triggerHost && host === triggerHost;
        if (!hasNewUnDeferredTab && !isTriggeredHost) continue;
      }

      const existingGroupId = siteGroupsByHost.get(host);
      try {
        if (existingGroupId !== undefined) {
          await chrome.tabs.group({
            groupId: existingGroupId,
            tabIds: freeTabs.map((t) => t.id)
          });
          for (const t of freeTabs) {
            const meta = tabMetaMap.get(t.id);
            if (meta) {
              meta.deferredUntilNewTab = false;
              meta.savedTopic = null;
            }
          }
          createdOrMerged++;
        } else if (freeTabs.length >= 2) {
          const title = formatDomainGroupTitle(host);
          const groupId = await chrome.tabs.group({
            createProperties: { windowId },
            tabIds: freeTabs.map((t) => t.id)
          });
          await chrome.tabGroups.update(groupId, {
            title,
            color: pickColor(title)
          });
          for (const t of freeTabs) {
            const meta = tabMetaMap.get(t.id);
            if (meta) {
              meta.deferredUntilNewTab = false;
              meta.savedTopic = null;
            }
          }
          createdOrMerged++;
        }
      } catch {}
    }
  }

  schedulePersist();
  return createdOrMerged;
}

function scheduleWindowOrganize(windowId, triggerTabId = null) {
  clearTimeout(windowTimers.get(windowId));
  const timer = setTimeout(() => {
    windowTimers.delete(windowId);
    enqueueWindowTask(windowId, () => organizeWindowTabs(windowId, false, triggerTabId));
  }, 150);
  windowTimers.set(windowId, timer);
}

// === イベントリスナー群 ===

chrome.tabs.onCreated.addListener(async (tab) => {
  const settings = await getSettings();
  await ensureHydrated();

  const initialUrl = getTabUrl(tab);
  const alreadyInGroup = tab.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE;

  const meta = {
    topic: null,
    savedTopic: null,
    isTaskTab: alreadyInGroup,
    openerTabId: tab.openerTabId || null,
    pendingInherit: false,
    deferredUntilNewTab: false
  };
  tabMetaMap.set(tab.id, meta);

  if (alreadyInGroup) {
    await inheritGroupTopicFromSiblings(tab, meta);
    schedulePersist();
    return;
  }

  if (isExplicitNewTabUrl(initialUrl)) {
    if (settings.newTabJoinGroup && settings.autoGroupEnabled && tab.openerTabId) {
      try {
        const parentTab = await chrome.tabs.get(tab.openerTabId);
        if (!isTabExcluded(parentTab, settings) && parentTab.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE) {
          const parentMeta = tabMetaMap.get(parentTab.id);
          meta.isTaskTab = true;
          meta.topic = parentMeta ? parentMeta.topic : null;
          await chrome.tabs.group({ groupId: parentTab.groupId, tabIds: [tab.id] }).catch(() => {});
        }
      } catch {}
    }
    schedulePersist();
    return;
  }

  if (tab.openerTabId) {
    meta.pendingInherit = true;
    if (!isUnresolvedBlankUrl(initialUrl)) {
      await resolvePendingInheritance(tab, meta, settings);
      if (meta.topic || meta.isTaskTab) {
        scheduleWindowOrganize(tab.windowId, tab.id);
      }
    }
  } else if (initialUrl.startsWith("http")) {
    scheduleWindowOrganize(tab.windowId, tab.id);
  }

  schedulePersist();
});

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  const isGrouped = tab.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE;

  if (isGrouped && !changeInfo.url && changeInfo.groupId === undefined && changeInfo.pinned === undefined) {
    return;
  }

  if (
    !changeInfo.url &&
    !changeInfo.title &&
    changeInfo.status !== "complete" &&
    changeInfo.pinned === undefined &&
    changeInfo.groupId === undefined
  ) {
    return;
  }

  const settings = await getSettings();
  await ensureHydrated();
  const meta = getOrCreateMeta(tabId, isGrouped);

  if (changeInfo.groupId === chrome.tabGroups.TAB_GROUP_ID_NONE) {
    if (meta.topic && settings.restoreTopicOnManualGroup) {
      meta.savedTopic = meta.topic;
    }
    meta.topic = null;
    meta.isTaskTab = false;
    schedulePersist();
    return;
  }

  if (changeInfo.pinned === true) {
    if (isGrouped) {
      chrome.tabs.ungroup(tabId).catch(() => {});
    }
    return;
  }

  if (changeInfo.url) {
    if (isExplicitNewTabUrl(changeInfo.url)) {
      meta.pendingInherit = false;
      if (isGrouped) {
        meta.isTaskTab = true;
        await inheritGroupTopicFromSiblings(tab, meta);
      } else if (settings.newTabJoinGroup && meta.openerTabId && settings.autoGroupEnabled) {
        try {
          const parentTab = await chrome.tabs.get(meta.openerTabId);
          if (!isTabExcluded(parentTab, settings) && parentTab.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE) {
            const parentMeta = tabMetaMap.get(parentTab.id);
            meta.isTaskTab = true;
            meta.topic = parentMeta ? parentMeta.topic : null;
            await chrome.tabs.group({ groupId: parentTab.groupId, tabIds: [tabId] }).catch(() => {});
          }
        } catch {}
      }
      schedulePersist();
      return;
    }

    if (isExcludedUrl(changeInfo.url, settings)) {
      meta.pendingInherit = false;
      meta.topic = null;
      meta.savedTopic = null;
      meta.isTaskTab = false;
      schedulePersist();
      if (isGrouped) {
        chrome.tabs.ungroup(tabId).catch(() => {});
      }
      return;
    }

    if (meta.pendingInherit && !isUnresolvedBlankUrl(changeInfo.url)) {
      await resolvePendingInheritance(tab, meta, settings);
      schedulePersist();
    }

    const searchTopic = extractSearchTopic(changeInfo.url);
    if (searchTopic && settings.autoGroupEnabled && settings.taskGroupEnabled && !isTabExcluded(tab, settings)) {
      if (isGrouped && meta.topic) {
        if (!hasTopicOverlap(meta.topic, searchTopic)) {
          meta.topic = searchTopic;
          meta.savedTopic = null;
          meta.isTaskTab = true;
          meta.deferredUntilNewTab = false;
          schedulePersist();
          await chrome.tabs.ungroup(tabId).catch(() => {});
          scheduleWindowOrganize(tab.windowId, tabId);
          return;
        }
      } else if (!meta.deferredUntilNewTab) {
        meta.topic = searchTopic;
        meta.savedTopic = null;
        meta.isTaskTab = true;
      }

      schedulePersist();
      if (!meta.deferredUntilNewTab) {
        scheduleWindowOrganize(tab.windowId, tabId);
      }
      return;
    }

    if (isGrouped && !meta.isTaskTab && !meta.topic && changeInfo.url.startsWith("http")) {
      const newHost = getBaseHost(changeInfo.url);
      if (newHost) {
        try {
          const [grp, groupMembers] = await Promise.all([
            chrome.tabGroups.get(tab.groupId),
            chrome.tabs.query({ windowId: tab.windowId, groupId: tab.groupId })
          ]);
          const otherMembers = groupMembers.filter((m) => m.id !== tabId);
          const expectedTitle = formatDomainGroupTitle(newHost).toLowerCase();
          const titleMismatch = grp.title && grp.title.toLowerCase() !== expectedTitle;
          const hostMismatch = otherMembers.length > 0 && otherMembers.every((m) => getBaseHost(getTabUrl(m)) !== newHost);

          if (titleMismatch && hostMismatch) {
            meta.deferredUntilNewTab = false;
            await chrome.tabs.ungroup(tabId).catch(() => {});
            scheduleWindowOrganize(tab.windowId, tabId);
            return;
          }
        } catch {}
      }
    }

    if (changeInfo.url.startsWith("http") && !meta.deferredUntilNewTab) {
      scheduleWindowOrganize(tab.windowId, tabId);
    }
  } else if ((changeInfo.title || changeInfo.status === "complete") && !isGrouped && !meta.deferredUntilNewTab && tab.url && tab.url.startsWith("http")) {
    scheduleWindowOrganize(tab.windowId, tabId);
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  tabMetaMap.delete(tabId);
  schedulePersist();
});

// === 手動アクション群 ===

async function ungroupAllTabs(windowId) {
  const settings = await getSettings();
  await ensureHydrated();

  const allTabs = await chrome.tabs.query({ windowId });
  const groupedTabIds = [];

  for (const tab of allTabs) {
    const meta = getOrCreateMeta(tab.id, false);
    if (tab.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE) {
      groupedTabIds.push(tab.id);
    }
    if (settings.restoreTopicOnManualGroup && meta.topic) {
      meta.savedTopic = meta.topic;
    } else if (!settings.restoreTopicOnManualGroup) {
      meta.savedTopic = null;
    }
    meta.topic = null;
    meta.isTaskTab = false;
    meta.pendingInherit = false;
    meta.deferredUntilNewTab = true;
  }

  schedulePersist();

  if (groupedTabIds.length === 0) return 0;

  await chrome.tabs.ungroup(groupedTabIds);
  return groupedTabIds.length;
}

async function closeCurrentGroup(windowId) {
  const [activeTab] = await chrome.tabs.query({ active: true, windowId });
  if (!activeTab || activeTab.groupId === chrome.tabGroups.TAB_GROUP_ID_NONE) {
    return 0;
  }

  const groupTabs = await chrome.tabs.query({
    windowId,
    groupId: activeTab.groupId
  });
  const tabIds = groupTabs.map((t) => t.id);

  if (tabIds.length > 0) {
    await chrome.tabs.remove(tabIds);
  }
  return tabIds.length;
}

chrome.commands.onCommand.addListener(async (command) => {
  if (command === "close-current-group") {
    try {
      const win = await chrome.windows.getLastFocused();
      if (win && win.id) await closeCurrentGroup(win.id);
    } catch {}
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  (async () => {
    try {
      const win = await chrome.windows.getLastFocused();
      const windowId = win?.id;
      if (!windowId) {
        sendResponse({ ok: false });
        return;
      }

      if (message.action === "GROUP_SIMILAR_TABS") {
        const createdCount = await enqueueWindowTask(windowId, () => organizeWindowTabs(windowId, true, null));
        sendResponse({ ok: true, createdCount: createdCount || 0 });
      } else if (message.action === "UNGROUP_ALL_TABS") {
        const ungroupedCount = await ungroupAllTabs(windowId);
        sendResponse({ ok: true, ungroupedCount });
      } else if (message.action === "CLOSE_CURRENT_GROUP") {
        const closedCount = await closeCurrentGroup(windowId);
        sendResponse({ ok: true, closedCount });
      } else {
        sendResponse({ ok: false });
      }
    } catch (err) {
      sendResponse({ ok: false, error: String(err) });
    }
  })();
  return true;
});