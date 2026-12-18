"use strict";

const reportList = document.querySelector("#reportList");
const userList = document.querySelector("#userList");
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
