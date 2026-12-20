"use strict";

const reportList = document.querySelector("#reportList");
const userList = document.querySelector("#userList");
const adAdminList = document.querySelector("#adAdminList");
let toastTimer;

async function api(url, options = {}) {
  const headers = new Headers(options.headers || {});
  if (options.body) headers.set("Content-Type", "application/json");
  const response = await fetch(url, { ...options, headers, credentials: "same-origin" });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "تعذر إكمال الطلب.");
  return data;
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]);
}

function showToast(message) {
  const toast = document.querySelector("#adminToast");
  toast.textContent = message;
  toast.classList.add("visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("visible"), 2600);
}

function dateText(value) {
  return new Date(value).toLocaleString("ar", { dateStyle: "medium", timeStyle: "short" });
}

async function loadReports() {
  reportList.innerHTML = '<div class="loading-state">جارٍ تحميل البلاغات…</div>';
  const { reports } = await api("/api/admin/reports");
  document.querySelector("#pendingCount").textContent = new Intl.NumberFormat("ar").format(reports.length);
  if (!reports.length) {
    reportList.innerHTML = '<div class="empty-state">لا توجد بلاغات جديدة. شكرًا لمتابعتك.</div>';
    return;
  }
  reportList.innerHTML = reports.map((report) => `
    <article class="report-card" data-report-id="${escapeHtml(report.id)}" data-target-type="${escapeHtml(report.target_type)}">
      <div class="report-meta"><span class="report-reason">${escapeHtml(report.reason)}</span><span>بلّغ ${escapeHtml(report.reporter_name)}</span><span>·</span><time>${escapeHtml(dateText(report.created_at))}</time></div>
      <div class="report-target">${report.target_type === "post" ? "منشور من " : "حساب "}${escapeHtml(report.target_name || "محتوى محذوف")}</div>
      ${report.target_caption ? `<p class="report-description">${escapeHtml(report.target_caption)}</p>` : ""}
      ${report.details ? `<p class="report-description">${escapeHtml(report.details)}</p>` : ""}
      <div class="report-actions">
        ${report.target_type === "post" ? '<button class="danger" data-report-action="remove_post">إزالة المنشور</button>' : ""}
        <button class="danger" data-report-action="suspend_user">إيقاف الحساب</button>
        <button class="approve" data-report-action="dismiss">رفض البلاغ</button>
      </div>
    </article>`).join("");
}

async function loadUsers(query = "") {
  userList.innerHTML = '<div class="loading-state">جارٍ تحميل الحسابات…</div>';
  const { users } = await api(`/api/admin/users?q=${encodeURIComponent(query)}`);
  if (!users.length) {
    userList.innerHTML = '<div class="empty-state">لا توجد حسابات مطابقة.</div>';
    return;
  }
  userList.innerHTML = users.map((user) => `
    <article class="user-row" data-user-id="${escapeHtml(user.id)}">
      <span class="user-avatar">${escapeHtml(user.display_name.slice(0, 1))}</span>
      <div class="user-info"><strong>${escapeHtml(user.display_name)}</strong><small>${escapeHtml(user.email)}</small></div>
      <span class="user-state ${user.role === "admin" ? "admin" : user.status === "suspended" ? "suspended" : ""}">${user.role === "admin" ? "مسؤول" : user.status === "suspended" ? "موقوف" : "نشط"}</span>
      ${user.role === "admin" ? "" : `<button class="user-status-button ${user.status === "suspended" ? "activate" : "suspend"}" data-user-status="${user.status === "suspended" ? "active" : "suspended"}">${user.status === "suspended" ? "إعادة التفعيل" : "إيقاف"}</button>`}
    </article>`).join("");
}

async function loadAds() {
  adAdminList.innerHTML = '<div class="loading-state">جارٍ تحميل الإعلانات…</div>';
  const status = document.querySelector("#adStatusFilter").value;
  const { ads } = await api(`/api/admin/ads?status=${encodeURIComponent(status)}`);
  document.querySelector("#pendingAdCount").textContent = new Intl.NumberFormat("ar").format(
    status === "pending" ? ads.length : ads.filter((ad) => ad.status === "pending").length,
  );
  if (!ads.length) {
    adAdminList.innerHTML = '<div class="empty-state">لا توجد إعلانات بهذه الحالة.</div>';
    return;
  }
  adAdminList.innerHTML = ads.map((ad) => `
    <article class="ad-admin-card" data-ad-id="${escapeHtml(ad.id)}">
      ${ad.media_url ? `<${ad.media_type === "video" ? "video" : "img"} class="ad-admin-media" ${ad.media_type === "video" ? 'controls playsinline' : ""} src="${escapeHtml(ad.media_url)}" ${ad.media_type === "video" ? "" : 'alt="' + escapeHtml(ad.title) + '"' }></${ad.media_type === "video" ? "video" : "img"}>` : ""}
      <div class="ad-admin-info">
        <div class="ad-admin-meta"><span class="report-reason">${escapeHtml(ad.category)}</span><span>${escapeHtml(ad.owner_name)}</span><time>${escapeHtml(dateText(ad.created_at))}</time></div>
        <h3>${escapeHtml(ad.title)}</h3>
        ${ad.description ? `<p>${escapeHtml(ad.description)}</p>` : ""}
        ${ad.phone ? `<p><strong>الهاتف:</strong> ${escapeHtml(ad.phone)}</p>` : ""}
        ${ad.link_url ? `<p><strong>الرابط:</strong> ${escapeHtml(ad.link_url)}</p>` : ""}
        <p><strong>الحالة:</strong> ${escapeHtml(ad.status)}</p>
      </div>
      <div class="ad-admin-actions">
        ${ad.status !== "approved" ? '<button class="approve" data-ad-action="approve">قبول ونشر</button>' : ""}
        ${ad.status !== "rejected" ? '<button class="danger" data-ad-action="reject">رفض</button>' : ""}
        ${ad.status === "approved" ? '<button class="danger" data-ad-action="expire">إيقاف الإعلان</button>' : ""}
      </div>
    </article>`).join("");
}

async function ensureAdmin() {
  try {
    const { user } = await api("/api/auth/me");
    if (user.role !== "admin") window.location.replace("/");
  } catch {
    window.location.replace("/");
  }
}

document.querySelectorAll("[data-panel]").forEach((button) => {
  button.addEventListener("click", () => {
    document.querySelectorAll("[data-panel]").forEach((tab) => tab.classList.toggle("selected", tab === button));
    document.querySelector("#reportsPanel").hidden = button.dataset.panel !== "reports";
    document.querySelector("#usersPanel").hidden = button.dataset.panel !== "users";
    document.querySelector("#adsPanel").hidden = button.dataset.panel !== "ads";
    if (button.dataset.panel === "ads") loadAds().catch((error) => showToast(error.message));
  });
});

document.querySelector("#refreshReports").addEventListener("click", () => loadReports().catch((error) => showToast(error.message)));
document.querySelector("#refreshUsers").addEventListener("click", () =>
  loadUsers(document.querySelector("#userSearch").value.trim()).catch((error) => showToast(error.message)));

let searchTimer;
document.querySelector("#userSearch").addEventListener("input", (event) => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => loadUsers(event.target.value.trim()).catch((error) => showToast(error.message)), 250);
});

reportList.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-report-action]");
  if (!button) return;
  const report = button.closest("[data-report-id]");
  if (button.dataset.reportAction === "suspend_user" && !window.confirm("هل تريد إيقاف الحساب المُبلّغ عنه؟")) return;
  if (button.dataset.reportAction === "remove_post" && !window.confirm("هل تريد إزالة هذا المنشور؟")) return;
  button.disabled = true;
  try {
    await api(`/api/admin/reports/${encodeURIComponent(report.dataset.reportId)}`, {
      method: "PATCH",
      body: JSON.stringify({ action: button.dataset.reportAction }),
    });
    await Promise.all([loadReports(), loadUsers(document.querySelector("#userSearch").value.trim())]);
    showToast("تم حفظ قرار الإشراف.");
  } catch (error) {
    showToast(error.message);
    button.disabled = false;
  }
});

userList.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-user-status]");
  if (!button) return;
  const user = button.closest("[data-user-id]");
  const status = button.dataset.userStatus;
  if (status === "suspended" && !window.confirm("هل تريد إيقاف هذا الحساب؟")) return;
  button.disabled = true;
  try {
    await api(`/api/admin/users/${encodeURIComponent(user.dataset.userId)}/status`, {
      method: "PATCH",
      body: JSON.stringify({ status }),
    });
    await loadUsers(document.querySelector("#userSearch").value.trim());
    showToast(status === "suspended" ? "تم إيقاف الحساب." : "تمت إعادة تفعيل الحساب.");
  } catch (error) {
    showToast(error.message);
    button.disabled = false;
  }
});

document.querySelector("#refreshAds").addEventListener("click", () => loadAds().catch((error) => showToast(error.message)));
document.querySelector("#adStatusFilter").addEventListener("change", () => loadAds().catch((error) => showToast(error.message)));

adAdminList.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-ad-action]");
  if (!button) return;
  const card = button.closest("[data-ad-id]");
  const action = button.dataset.adAction;
  if (!window.confirm(action === "approve" ? "هل تريد قبول ونشر هذا الإعلان؟" : action === "reject" ? "هل تريد رفض هذا الإعلان؟" : "هل تريد إيقاف هذا الإعلان؟")) return;
  button.disabled = true;
  try {
    await api(`/api/admin/ads/${encodeURIComponent(card.dataset.adId)}`, {
      method: "PATCH",
      body: JSON.stringify({ action }),
    });
    await loadAds();
    showToast(action === "approve" ? "تم قبول ونشر الإعلان." : action === "reject" ? "تم رفض الإعلان." : "تم إيقاف الإعلان.");
  } catch (error) {
    showToast(error.message);
    button.disabled = false;
  }
});

document.querySelector("#adminLogout").addEventListener("click", async () => {
  try {
    await api("/api/auth/logout", { method: "POST" });
    window.location.replace("/");
  } catch (error) {
    showToast(error.message);
  }
});

(async () => {
  await ensureAdmin();
  try {
    await Promise.all([loadReports(), loadUsers()]);
  } catch (error) {
    showToast(error.message);
  }
})();
