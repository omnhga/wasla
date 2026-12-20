"use strict";

const postsElement = document.querySelector("#posts");
const authDialog = document.querySelector("#authDialog");
const reportDialog = document.querySelector("#reportDialog");
const mediaInput = document.querySelector("#mediaInput");
const captionInput = document.querySelector("#captionInput");
const selectedFile = document.querySelector("#selectedFile");
const reactions = {
  like: { emoji: "👍", label: "إعجاب", className: "" },
  love: { emoji: "❤️", label: "أحببته", className: "selected-love" },
  angry: { emoji: "😡", label: "غاضب", className: "selected-angry" },
};

let posts = [];
let currentUser = null;
let pendingFile = null;
let mediaValidationPending = false;
let reportTarget = null;
let toastTimeout;

async function api(url, options = {}) {
  const headers = new Headers(options.headers || {});
  if (options.body && !(options.body instanceof FormData)) headers.set("Content-Type", "application/json");
  const response = await fetch(url, { ...options, headers, credentials: "same-origin" });
  if (response.status === 204) return null;
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "تعذر إكمال الطلب.");
  return data;
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]);
}

function numberText(value) {
  return new Intl.NumberFormat("ar").format(Number(value) || 0);
}

function showToast(message) {
  const toast = document.querySelector("#toast");
  toast.textContent = message;
  toast.classList.add("visible");
  clearTimeout(toastTimeout);
  toastTimeout = setTimeout(() => toast.classList.remove("visible"), 2800);
}

function initials(name) {
  return escapeHtml((name || "و").trim().slice(0, 1));
}

function renderPost(post) {
  const myReaction = post.my_reaction || null;
  const reaction = myReaction ? reactions[myReaction] : null;
  const totals = Number(post.likes) + Number(post.loves) + Number(post.angry);
  const media = post.media_url
    ? post.media_type === "video"
      ? `<video class="post-media" controls playsinline preload="metadata" src="${escapeHtml(post.media_url)}"></video>`
      : `<img class="post-media" src="${escapeHtml(post.media_url)}" alt="صورة شاركها ${escapeHtml(post.author_name)}" loading="lazy" />`
    : "";
  const caption = post.caption
    ? `<p class="post-caption">${escapeHtml(post.caption).replace(/(#[\p{L}_]+)/gu, '<span class="tag">$1</span>')}</p>`
    : "";
  const comments = (post.comments || []).map((comment) =>
    `<div class="comment-item"><strong>${escapeHtml(comment.name)}</strong>${escapeHtml(comment.text)}</div>`,
  ).join("");
  const isOpen = post.commentsOpen;

  return `
    <article class="post-card" id="post-${escapeHtml(post.id)}" data-post-id="${escapeHtml(post.id)}">
      <header class="post-head">
        <span class="post-avatar avatar-fallback">${initials(post.author_name)}</span>
        <div class="post-author"><strong>${escapeHtml(post.author_name)}</strong><small>${escapeHtml(new Date(post.created_at).toLocaleString("ar", { dateStyle: "medium", timeStyle: "short" }))} <span>·</span> 🌐</small></div>
        <button class="post-menu" type="button" data-action="report-user" aria-label="الإبلاغ عن الحساب">···</button>
      </header>
      ${caption}
      ${media}
      <div class="post-stats">
        <span class="reaction-summary"><span class="reaction-bubbles"><i>❤️</i><i>👍</i></span>${numberText(totals)} تفاعل</span>
        <span>${numberText(post.comment_count)} تعليق</span>
      </div>
      <div class="post-actions">
        <div class="reaction-wrap">
          <div class="reaction-picker" aria-label="اختر تفاعلك">
            ${Object.entries(reactions).map(([key, item]) =>
              `<button type="button" data-reaction="${key}" aria-label="${item.label}">${item.emoji}</button>`,
            ).join("")}
          </div>
          <button class="action-button ${reaction ? reaction.className : ""}" type="button" data-action="react">
            <span class="action-icon">${reaction ? reaction.emoji : "♡"}</span><span>${reaction ? reaction.label : "تفاعل"}</span>
          </button>
          <button class="reaction-menu-toggle" type="button" data-action="toggle-reactions" aria-label="اختيار نوع التفاعل" aria-expanded="false">⌄</button>
        </div>
        <button class="action-button" type="button" data-action="comments"><span class="action-icon">▱</span><span>تعليق</span></button>
        <button class="action-button" type="button" data-action="share"><span class="action-icon">↗</span><span>مشاركة</span></button>
        <button class="action-button report-action" type="button" data-action="report"><span class="action-icon">⚑</span><span>إبلاغ</span></button>
      </div>
      ${isOpen ? `
        <section class="comments">
          <div class="comment-list">${comments}</div>
          <form class="comment-form">
            <input name="comment" type="text" placeholder="اكتبي تعليقًا..." aria-label="اكتبي تعليقًا" required maxlength="500" />
            <button type="submit">إرسال</button>
          </form>
        </section>` : ""}
    </article>`;
}

function renderPosts() {
  if (!posts.length) {
    postsElement.innerHTML = `<div class="empty-feed"><strong>الموجز يبدأ منك ✳</strong>سجّل الدخول وشارك أول صورة أو فيديو قصير في وِصال.</div>`;
    return;
  }
  postsElement.innerHTML = posts.map(renderPost).join("");
}

function updateAuthControls() {
  const signedIn = Boolean(currentUser);
  document.querySelector("#authControls").hidden = signedIn;
  document.querySelector("#userControls").hidden = !signedIn;
  document.querySelector("#userGreeting").textContent = currentUser?.name || "";
  document.querySelector("#welcomeName").textContent = currentUser ? `أهلًا، ${currentUser.name}` : "مرحبًا بك في وِصال";
  document.querySelector("#profileButton .profile-avatar").textContent = currentUser?.name?.trim().slice(0, 1) || "و";
  document.querySelector("#adminShortcut").hidden = currentUser?.role !== "admin";
  document.querySelector("#sidebarAdminLink").hidden = currentUser?.role !== "admin";
}

async function refreshPosts() {
  const data = await api("/api/posts");
  const openIds = new Set(posts.filter((post) => post.commentsOpen).map((post) => post.id));
  posts = data.posts.map((post) => ({ ...post, commentsOpen: openIds.has(post.id) }));
  renderPosts();
}

async function refreshUser() {
  try {
    currentUser = (await api("/api/auth/me")).user;
  } catch (error) {
    if (error.message !== "سجّل الدخول للمتابعة." && !error.message.includes("الجلسة غير صالحة")) showToast(error.message);
    currentUser = null;
  }
  updateAuthControls();
}

function openComposer() {
  if (!currentUser) {
    openAuth("login");
    return;
  }
  captionInput.hidden = false;
  captionInput.focus();
  document.querySelector("#composer").scrollIntoView({ behavior: "smooth", block: "center" });
}

function openAuth(mode) {
  setAuthMode(mode);
  document.querySelector("#authError").hidden = true;
  authDialog.showModal();
}

function setAuthMode(mode) {
  const registering = mode === "register";
  document.querySelector("#loginForm").hidden = registering;
  document.querySelector("#registerForm").hidden = !registering;
  document.querySelector("#authTitle").textContent = registering ? "انضمي إلى وِصال" : "مرحبًا بعودتك";
  document.querySelector("#authSubtitle").textContent = registering ? "أنشئي حسابًا وشاركي لحظاتك." : "سجّلي الدخول لتشاركي لحظاتك.";
  document.querySelectorAll("[data-auth-tab]").forEach((tab) => tab.classList.toggle("selected", tab.dataset.authTab === mode));
}

document.querySelector("#openComposer").addEventListener("click", openComposer);
document.querySelector("#composerPrompt").addEventListener("click", openComposer);
document.querySelector("#mobileCompose").addEventListener("click", openComposer);
document.querySelectorAll("[data-open-auth]").forEach((button) => button.addEventListener("click", () => openAuth(button.dataset.openAuth)));
document.querySelectorAll("[data-auth-tab]").forEach((button) => button.addEventListener("click", () => setAuthMode(button.dataset.authTab)));
document.querySelectorAll("[data-close-dialog]").forEach((button) => button.addEventListener("click", () => button.closest("dialog").close()));

for (const [formId, route] of [["loginForm", "/api/auth/login"], ["registerForm", "/api/auth/register"]]) {
  document.querySelector(`#${formId}`).addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const values = Object.fromEntries(new FormData(form));
    const payload = route.endsWith("register")
      ? { name: values.name, email: values.email, password: values.password }
      : { email: values.email, password: values.password };
    try {
      currentUser = (await api(route, { method: "POST", body: JSON.stringify(payload) })).user;
      form.reset();
      authDialog.close();
      updateAuthControls();
      await refreshPosts();
      showToast("أهلًا بك في وِصال");
    } catch (error) {
      const errorElement = document.querySelector("#authError");
      errorElement.textContent = error.message;
      errorElement.hidden = false;
    }
  });
}

document.querySelector("#logoutButton").addEventListener("click", async () => {
  try {
    await api("/api/auth/logout", { method: "POST" });
    currentUser = null;
    updateAuthControls();
    await refreshPosts();
    showToast("تم تسجيل الخروج.");
  } catch (error) {
    showToast(error.message);
  }
});

document.querySelector("#profileButton").addEventListener("click", () => document.querySelector("#logoutButton").click());

document.querySelectorAll("[data-upload]").forEach((button) => {
  button.addEventListener("click", () => {
    if (!currentUser) {
      openAuth("login");
      return;
    }
    captionInput.hidden = false;
    mediaInput.accept = button.dataset.upload === "video" ? "video/mp4,video/webm" : "image/jpeg,image/png,image/webp,image/gif";
    mediaInput.click();
  });
});

async function getVideoDuration(file) {
  const video = document.createElement("video");
  const objectUrl = URL.createObjectURL(file);
  video.preload = "metadata";
  video.src = objectUrl;
  try {
    const duration = await new Promise((resolve, reject) => {
      video.addEventListener("loadedmetadata", () => resolve(video.duration), { once: true });
      video.addEventListener("error", () => reject(new Error("تعذر قراءة مدة هذا الفيديو.")), { once: true });
    });
    if (!Number.isFinite(duration)) throw new Error("تعذر قراءة مدة هذا الفيديو.");
    if (duration > 30) throw new Error("مدة الفيديو يجب ألا تتجاوز 30 ثانية.");
    return duration;
  } finally {
    URL.revokeObjectURL(objectUrl);
    video.removeAttribute("src");
    video.load();
  }
}

mediaInput.addEventListener("change", async () => {
  if (mediaInput.dataset.story === "true") return;
  const file = mediaInput.files?.[0];
  if (!file) return;
  const allowed = ["image/jpeg", "image/png", "image/webp", "image/gif", "video/mp4", "video/webm"];
  if (!allowed.includes(file.type) || file.size > 150 * 1024 * 1024) {
    pendingFile = null;
    selectedFile.hidden = true;
    showToast("نوع الملف غير مدعوم أو يتجاوز 150 ميغابايت.");
    mediaInput.value = "";
    return;
  }
  pendingFile = null;
  captionInput.hidden = false;
  mediaValidationPending = file.type.startsWith("video/");
  document.querySelector("#postButton").disabled = mediaValidationPending;
  selectedFile.hidden = false;
  selectedFile.textContent = mediaValidationPending ? "جارٍ التحقق من مدة الفيديو…" : `صورة جاهزة للنشر: ${file.name}`;
  try {
    const duration = mediaValidationPending ? await getVideoDuration(file) : null;
    pendingFile = file;
    selectedFile.textContent = `${mediaValidationPending ? `فيديو (${duration.toFixed(1)} ثانية)` : "صورة"} جاهز للنشر: ${file.name}`;
  } catch (error) {
    mediaInput.value = "";
    selectedFile.hidden = true;
    showToast(error.message);
  } finally {
    mediaValidationPending = false;
    document.querySelector("#postButton").disabled = false;
  }
});

document.querySelector("#postButton").addEventListener("click", async () => {
  if (!currentUser) {
    openAuth("login");
    return;
  }
  if (mediaValidationPending) {
    showToast("انتظري حتى ينتهي التحقق من الفيديو.");
    return;
  }
  const caption = captionInput.value.trim();
  if (!pendingFile && !caption) {
    openComposer();
    return;
  }
  const formData = new FormData();
  formData.append("caption", caption);
  if (pendingFile) formData.append("media", pendingFile);
  const button = document.querySelector("#postButton");
  button.disabled = true;
  button.textContent = "جارٍ النشر…";
  try {
    await api("/api/posts", { method: "POST", body: formData });
    captionInput.value = "";
    captionInput.hidden = true;
    pendingFile = null;
    mediaInput.value = "";
    mediaInput.accept = "image/*,video/*";
    selectedFile.hidden = true;
    await refreshPosts();
    document.querySelector(".feed-heading").scrollIntoView({ behavior: "smooth", block: "start" });
    showToast("تم نشر لحظتك.");
  } catch (error) {
    showToast(error.message);
  } finally {
    button.disabled = false;
    button.innerHTML = 'نشر <span>←</span>';
  }
});

postsElement.addEventListener("click", async (event) => {
  const button = event.target.closest("button");
  if (!button) return;
  const card = button.closest("[data-post-id]");
  const post = posts.find((item) => item.id === card?.dataset.postId);
  if (!post) return;

  if (button.dataset.reaction || button.dataset.action === "react") {
    if (!currentUser) return openAuth("login");
    const chosen = button.dataset.reaction || (post.my_reaction ? null : "like");
    try {
      await api(`/api/posts/${encodeURIComponent(post.id)}/reaction`, {
        method: "PUT",
        body: JSON.stringify({ kind: chosen }),
      });
      await refreshPosts();
      showToast(chosen ? `تم تسجيل تفاعلك: ${reactions[chosen].label}.` : "تم إلغاء التفاعل.");
    } catch (error) {
      showToast(error.message);
    }
  } else if (button.dataset.action === "toggle-reactions") {
    const wrap = button.closest(".reaction-wrap");
    const isOpen = wrap.classList.toggle("open");
    button.setAttribute("aria-expanded", String(isOpen));
  } else if (button.dataset.action === "comments") {
    if (!currentUser) return openAuth("login");
    post.commentsOpen = !post.commentsOpen;
    renderPosts();
    if (post.commentsOpen) postsElement.querySelector(`[data-post-id="${CSS.escape(post.id)}"] .comment-form input`)?.focus();
  } else if (button.dataset.action === "share") {
    const url = `${window.location.origin}/#post-${post.id}`;
    try {
      if (navigator.share) await navigator.share({ title: "من وِصال", url });
      else {
        await navigator.clipboard.writeText(url);
        showToast("تم نسخ رابط المنشور.");
      }
    } catch (error) {
      if (error.name !== "AbortError") showToast("تعذرت مشاركة الرابط.");
    }
  } else if (button.dataset.action === "report" || button.dataset.action === "report-user") {
    if (!currentUser) return openAuth("login");
    const reportUser = button.dataset.action === "report-user";
    reportTarget = { targetType: reportUser ? "user" : "post", targetId: reportUser ? post.user_id : post.id };
    document.querySelector("#reportDialog h2").textContent = reportUser ? "الإبلاغ عن حساب" : "الإبلاغ عن منشور";
    document.querySelector("#reportError").hidden = true;
    reportDialog.showModal();
  }
});

postsElement.addEventListener("submit", async (event) => {
  if (!event.target.matches(".comment-form")) return;
  event.preventDefault();
  const card = event.target.closest("[data-post-id]");
  const post = posts.find((item) => item.id === card.dataset.postId);
  const body = event.target.elements.comment.value.trim();
  if (!post || !body) return;
  try {
    await api(`/api/posts/${encodeURIComponent(post.id)}/comments`, { method: "POST", body: JSON.stringify({ body }) });
    post.commentsOpen = true;
    await refreshPosts();
    postsElement.querySelector(`[data-post-id="${CSS.escape(post.id)}"] .comment-form input`)?.focus();
    showToast("تم نشر تعليقك.");
  } catch (error) {
    showToast(error.message);
  }
});

document.addEventListener("click", (event) => {
  if (event.target.closest(".reaction-wrap")) return;
  document.querySelectorAll(".reaction-wrap.open").forEach((wrap) => {
    wrap.classList.remove("open");
    wrap.querySelector(".reaction-menu-toggle")?.setAttribute("aria-expanded", "false");
  });
});

document.querySelector("#reportForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const values = Object.fromEntries(new FormData(form));
  try {
    await api("/api/reports", {
      method: "POST",
      body: JSON.stringify({ ...reportTarget, reason: values.reason, details: values.details }),
    });
    reportDialog.close();
    form.reset();
    showToast("وصل بلاغك لفريق الإشراف.");
  } catch (error) {
    const errorElement = document.querySelector("#reportError");
    errorElement.textContent = error.message;
    errorElement.hidden = false;
  }
});

document.querySelector(".search input").addEventListener("input", (event) => {
  const query = event.target.value.trim().toLocaleLowerCase("ar");
  document.querySelectorAll(".post-card").forEach((card) => {
    card.hidden = query !== "" && !card.textContent.toLocaleLowerCase("ar").includes(query);
  });
});

document.querySelectorAll(".follow-button").forEach((button) => {
  button.addEventListener("click", () => {
    const following = button.classList.toggle("following");
    button.textContent = following ? "✓" : "＋";
  });
});

document.querySelector("#todayDate").textContent = new Intl.DateTimeFormat("ar", {
  weekday: "long",
  day: "numeric",
  month: "long",
  year: "numeric",
}).format(new Date());

let commercialAds = [];

async function refreshAds() {
  try {
    const data = await api("/api/ads");
    commercialAds = data.ads;
    renderAds(commercialAds);
  } catch (error) {
    document.querySelector("#adsGrid").innerHTML = `<div class="empty-feed">${escapeHtml(error.message)}</div>`;
  }
}

function renderAds(ads) {
  const grid = document.querySelector("#adsGrid");
  if (!ads.length) {
    grid.innerHTML = `<div class="empty-feed">لا توجد إعلانات تجارية نشطة حاليًا.</div>`;
    return;
  }
  grid.innerHTML = ads.map((ad) => {
    const media = ad.media_url
      ? ad.media_type === "video"
        ? `<video class="ad-media" controls playsinline preload="metadata" src="${escapeHtml(ad.media_url)}"></video>`
        : `<img class="ad-media" src="${escapeHtml(ad.media_url)}" alt="${escapeHtml(ad.title)}" loading="lazy" />`
      : "";
    return `
      <article class="ad-card" data-ad-id="${escapeHtml(ad.id)}" data-ad-category="${escapeHtml(ad.category)}">
        ${media}
        <div class="ad-card-body">
          <span class="ad-badge">إعلان تجاري · ${escapeHtml(ad.category)}</span>
          <h3>${escapeHtml(ad.title)}</h3>
          ${ad.description ? `<p>${escapeHtml(ad.description)}</p>` : ""}
          <div class="ad-meta">
            ${ad.phone ? `<a href="tel:${escapeHtml(ad.phone)}" data-ad-action="phone">اتصال واتساب</a>` : ""}
            ${ad.link_url ? `<a href="${escapeHtml(ad.link_url)}" target="_blank" rel="noopener noreferrer" data-ad-action="link">زيارة الموقع</a>` : ""}
            <button type="button" data-ad-action="share">مشاركة</button>
          </div>
        </div>
      </article>`;
  }).join("");
  ads.forEach((ad) => {
    fetch(`/api/ads/${encodeURIComponent(ad.id)}/view`, { method: "POST", credentials: "same-origin" }).catch(() => {});
  });
}

document.querySelector("#openAdDialog").addEventListener("click", () => {
  if (!currentUser) return openAuth("login");
  document.querySelector("#adError").hidden = true;
  document.querySelector("#adDialog").showModal();
});

document.querySelector("#createAdHeader").addEventListener("click", () => {
  document.querySelector("#openAdDialog").click();
});

document.querySelector("#adForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const formData = new FormData(form);
  const submitButton = form.querySelector("button[type='submit']");
  submitButton.disabled = true;
  try {
    const result = await api("/api/ads", { method: "POST", body: formData });
    document.querySelector("#adDialog").close();
    form.reset();
    await refreshMyAds();
    showToast(result.message);
  } catch (error) {
    const errorElement = document.querySelector("#adError");
    errorElement.textContent = error.message;
    errorElement.hidden = false;
  } finally {
    submitButton.disabled = false;
  }
});

async function refreshMyAds() {
  if (!currentUser) {
    document.querySelector("#myAdsToggle").hidden = true;
    document.querySelector("#myAdsList").hidden = true;
    return;
  }
  document.querySelector("#myAdsToggle").hidden = false;
  try {
    const data = await api("/api/ads/mine");
    const list = document.querySelector("#myAdsList");
    list.innerHTML = data.ads.map((ad) => `
      <article class="my-ad-row" data-my-ad-id="${escapeHtml(ad.id)}">
        <div><strong>${escapeHtml(ad.title)}</strong><small>${escapeHtml(ad.category)} · المشاهدات ${numberText(ad.views_count)} · النقرات ${numberText(ad.clicks_count)}</small></div>
        <span class="my-ad-status ${escapeHtml(ad.status)}">${ad.status === "approved" ? "مقبول ونشط" : ad.status === "pending" ? "قيد المراجعة" : ad.status === "rejected" ? "مرفوض" : "منتهي"}</span>
        <button type="button" data-delete-ad="${escapeHtml(ad.id)}">حذف</button>
      </article>`).join("") || `<p class="small-muted">لم تنشر أي إعلانات بعد.</p>`;
  } catch (error) {
    showToast(error.message);
  }
}

document.querySelector("#myAdsToggle").addEventListener("click", () => {
  const list = document.querySelector("#myAdsList");
  list.hidden = !list.hidden;
  if (!list.hidden) refreshMyAds();
});

document.querySelector("#myAdsList").addEventListener("click", async (event) => {
  const button = event.target.closest("[data-delete-ad]");
  if (!button) return;
  if (!window.confirm("هل تريد حذف هذا الإعلان؟")) return;
  button.disabled = true;
  try {
    await api(`/api/ads/${encodeURIComponent(button.dataset.deleteAd)}`, { method: "DELETE" });
    await refreshMyAds();
    await refreshAds();
    showToast("تم حذف الإعلان.");
  } catch (error) {
    button.disabled = false;
    showToast(error.message);
  }
});

document.querySelectorAll("[data-ad-category]").forEach((button) => {
  button.addEventListener("click", () => {
    document.querySelectorAll("[data-ad-category]").forEach((item) => item.classList.remove("selected"));
    button.classList.add("selected");
    const category = button.dataset.adCategory;
    renderAds(category === "الكل" ? commercialAds : commercialAds.filter((ad) => ad.category === category));
  });
});

document.querySelector("#adsGrid").addEventListener("click", async (event) => {
  const action = event.target.closest("[data-ad-action]");
  const card = event.target.closest("[data-ad-id]");
  if (!action || !card) return;
  const ad = commercialAds.find((item) => item.id === card.dataset.adId);
  if (!ad) return;
  if (action.dataset.adAction === "link") {
    fetch(`/api/ads/${encodeURIComponent(ad.id)}/click`, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
    }).catch(() => {});
  }
  if (action.dataset.adAction === "share") {
    event.preventDefault();
    const url = `${window.location.origin}/#ad-${ad.id}`;
    try {
      if (navigator.share) await navigator.share({ title: ad.title, text: ad.description, url });
      else {
        await navigator.clipboard.writeText(url);
        showToast("تم نسخ رابط الإعلان.");
      }
    } catch (error) {
      if (error.name !== "AbortError") showToast("تعذر مشاركة الإعلان.");
    }
  }
});

let activeConversationId = null;
let storyMediaValidationPending = false;

async function refreshFriendSuggestions() {
  if (!currentUser) {
    document.querySelector("#friendSuggestions").innerHTML = `<p class="small-muted">سجّل الدخول لرؤية الاقتراحات.</p>`;
    document.querySelector("#friendCount").textContent = "0 اقتراحات";
    return;
  }
  try {
    const data = await api("/api/friends/suggestions");
    document.querySelector("#friendCount").textContent = `${numberText(data.users.length)} اقتراحات`;
    document.querySelector("#friendSuggestions").innerHTML = data.users.map((user) => `
      <div class="friend-suggestion" data-user-id="${escapeHtml(user.id)}">
        <span class="avatar-fallback">${initials(user.display_name)}</span>
        <strong>${escapeHtml(user.display_name)}</strong>
        <button type="button" data-add-friend="${escapeHtml(user.id)}">إضافة</button>
      </div>`).join("") || `<p class="small-muted">لا توجد اقتراحات جديدة الآن.</p>`;
  } catch (error) {
    showToast(error.message);
  }
}

document.querySelector("#friendSuggestions").addEventListener("click", async (event) => {
  const button = event.target.closest("[data-add-friend]");
  if (!button) return;
  button.disabled = true;
  try {
    await api(`/api/friends/${encodeURIComponent(button.dataset.addFriend)}`, { method: "POST" });
    button.textContent = "تمت الإضافة";
    showToast("تم إرسال طلب الصداقة.");
  } catch (error) {
    button.disabled = false;
    showToast(error.message);
  }
});

async function refreshStories() {
  try {
    const data = await api("/api/stories");
    const addCard = document.querySelector("#addStoryBtn");
    document.querySelectorAll(".story-card.dynamic-story").forEach((card) => card.remove());
    data.stories.forEach((story) => {
      const card = document.createElement("div");
      card.className = "story-card dynamic-story";
      card.innerHTML = story.media_type === "video"
        ? `<video class="story-media" muted playsinline src="${escapeHtml(story.media_url)}"></video>`
        : `<img class="story-media" src="${escapeHtml(story.media_url)}" alt="لحظة ${escapeHtml(story.author_name)}" />`;
      card.insertAdjacentHTML("beforeend", `<span class="story-label">${escapeHtml(story.author_name)}</span>`);
      addCard.after(card);
    });
  } catch (error) {
    showToast(error.message);
  }
}

document.querySelector("#addStoryBtn").addEventListener("click", () => {
  if (!currentUser) return openAuth("login");
  mediaInput.accept = "image/jpeg,image/png,image/webp,image/gif,video/mp4,video/webm";
  mediaInput.dataset.story = "true";
  mediaInput.click();
});

mediaInput.addEventListener("change", async () => {
  if (mediaInput.dataset.story !== "true") return;
  const file = mediaInput.files?.[0];
  mediaInput.dataset.story = "false";
  if (!file) return;
  const allowed = ["image/jpeg", "image/png", "image/webp", "image/gif", "video/mp4", "video/webm"];
  if (!allowed.includes(file.type) || file.size > 150 * 1024 * 1024) {
    showToast("نوع الملف غير مدعوم أو يتجاوز 150 ميغابايت.");
    mediaInput.value = "";
    return;
  }
  const formData = new FormData();
  formData.append("media", file);
  try {
    await api("/api/stories", { method: "POST", body: formData });
    mediaInput.value = "";
    showToast("تمت إضافة اللحظة.");
    await refreshStories();
  } catch (error) {
    showToast(error.message);
  }
});

async function openSocialDialog() {
  if (!currentUser) return openAuth("login");
  document.querySelector("#socialDialog").showModal();
  await refreshConversations();
}

async function refreshConversations() {
  try {
    const data = await api("/api/conversations");
    const list = document.querySelector("#conversationList");
    list.innerHTML = data.conversations.map((conversation) => `
      <button type="button" class="conversation-item" data-conversation-id="${escapeHtml(conversation.id)}">
        <span class="avatar-fallback">${initials(conversation.display_name)}</span>
        <span><strong>${escapeHtml(conversation.display_name)}</strong><small>${escapeHtml(conversation.last_message || "ابدأ محادثة")}</small></span>
      </button>`).join("") || `<p class="small-muted">أضيفي صديقًا لتبدأي المحادثة.</p>`;
  } catch (error) {
    showToast(error.message);
  }
}

async function openConversation(id, name) {
  activeConversationId = id;
  document.querySelector("#conversationTitle").textContent = name;
  document.querySelector("#messageForm").hidden = false;
  try {
    const data = await api(`/api/messages/${encodeURIComponent(id)}`);
    document.querySelector("#messageList").innerHTML = data.messages.map((message) => `
      <div class="message-bubble ${message.sender_id === currentUser.id ? "mine" : "theirs"}">${escapeHtml(message.body)}</div>`).join("") || `<p class="small-muted">لا توجد رسائل بعد.</p>`;
  } catch (error) {
    showToast(error.message);
  }
}

document.querySelector("#conversationList").addEventListener("click", (event) => {
  const button = event.target.closest("[data-conversation-id]");
  if (!button) return;
  openConversation(button.dataset.conversationId, button.querySelector("strong").textContent);
});

document.querySelector("#messageForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!activeConversationId) return;
  const form = event.currentTarget;
  const body = form.elements.body.value.trim();
  if (!body) return;
  try {
    await api(`/api/messages/${encodeURIComponent(activeConversationId)}`, {
      method: "POST",
      body: JSON.stringify({ body }),
    });
    form.reset();
    await openConversation(activeConversationId, document.querySelector("#conversationTitle").textContent);
    await refreshConversations();
  } catch (error) {
    showToast(error.message);
  }
});

document.querySelector("#messagesLink").addEventListener("click", (event) => {
  event.preventDefault();
  openSocialDialog();
});
document.querySelector("#mobileMessagesLink").addEventListener("click", (event) => {
  event.preventDefault();
  openSocialDialog();
});

(async function initialize() {
  await refreshUser();
  await refreshFriendSuggestions();
  await refreshStories();
  await refreshAds();
  await refreshMyAds();
  try {
    await refreshPosts();
  } catch (error) {
    postsElement.innerHTML = `<div class="empty-feed"><strong>تعذر تحميل الموجز</strong>${escapeHtml(error.message)}<br />تحققي من تشغيل الخادم واتصال قاعدة البيانات.</div>`;
  }
})();
