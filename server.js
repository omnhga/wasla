"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const express = require("express");
const helmet = require("helmet");
const multer = require("multer");
const { Pool } = require("pg");

const app = express();
const execFileAsync = promisify(execFile);
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const port = Number(process.env.PORT || 3000);
const appOrigin = process.env.APP_ORIGIN || process.env.RENDER_EXTERNAL_URL || `http://localhost:${port}`;
const sessionDurationMs = 1000 * 60 * 60 * 24 * 14;
const uploadDirectory = path.join(__dirname, "uploads");
const uploadExtensions = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "image/gif": ".gif",
  "video/mp4": ".mp4",
  "video/webm": ".webm",
};

fs.mkdirSync(uploadDirectory, { recursive: true });
app.disable("x-powered-by");
app.use(helmet({ crossOriginResourcePolicy: { policy: "same-site" } }));
app.use(express.json({ limit: "1mb" }));

const mediaUpload = multer({
  storage: multer.diskStorage({
    destination: uploadDirectory,
    filename: (_request, file, callback) => {
      callback(null, `${crypto.randomUUID()}${uploadExtensions[file.mimetype]}`);
    },
  }),
  limits: { fileSize: 150 * 1024 * 1024, files: 1 },
  fileFilter: (_request, file, callback) => {
    if (!uploadExtensions[file.mimetype]) {
      callback(new Error("يسمح فقط بصور JPEG وPNG وWebP وGIF وفيديو MP4 وWebM."));
      return;
    }
    callback(null, true);
  },
});

function hash(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function passwordHash(password) {
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(password, salt, 64);
  return `scrypt$${salt.toString("hex")}$${derived.toString("hex")}`;
}

function verifyPassword(password, encoded) {
  const [algorithm, saltHex, hashHex] = encoded.split("$");
  if (algorithm !== "scrypt" || !saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, "hex");
  const actual = crypto.scryptSync(password, Buffer.from(saltHex, "hex"), expected.length);
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

function publicUser(user) {
  return { id: user.id, name: user.display_name, role: user.role };
}

function validEmail(value) {
  return typeof value === "string" && value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

async function initializeDatabase() {
  const schema = fs.readFileSync(path.join(__dirname, "schema.sql"), "utf8");
  await pool.query(schema);

  const adminEmail = process.env.ADMIN_EMAIL?.trim().toLowerCase();
  const adminPassword = process.env.ADMIN_PASSWORD;
  if (adminEmail || adminPassword) {
    if (!validEmail(adminEmail) || typeof adminPassword !== "string" || adminPassword.length < 12) {
      throw new Error("ADMIN_EMAIL and an ADMIN_PASSWORD of at least 12 characters must both be configured.");
    }

    await pool.query(
      `INSERT INTO users (display_name, email, password_hash, role)
       VALUES ('مدير Wasla', $1, $2, 'admin')
       ON CONFLICT (email) DO NOTHING`,
      [adminEmail, passwordHash(adminPassword)],
    );
  }
}

async function validateVideoDuration(filePath) {
  let output;
  try {
    ({ stdout: output } = await execFileAsync("ffprobe", [
      "-v", "error",
      "-show_entries", "format=duration:stream=codec_type,duration",
      "-of", "json",
      filePath,
    ], { timeout: 10_000, maxBuffer: 64 * 1024 }));
  } catch (error) {
    if (error.code === "ENOENT") {
      const missingTool = new Error("يتطلب التحقق من مدة الفيديو تثبيت ffprobe على الخادم.");
      missingTool.statusCode = 503;
      throw missingTool;
    }
    const invalidVideo = new Error("تعذر قراءة ملف الفيديو.");
    invalidVideo.statusCode = 415;
    throw invalidVideo;
  }
  let metadata;
  try {
    metadata = JSON.parse(output);
  } catch {
    const invalidMetadata = new Error("تعذر قراءة بيانات الفيديو.");
    invalidMetadata.statusCode = 415;
    throw invalidMetadata;
  }
  const streams = metadata.streams || [];
  const videoStreams = streams.filter((stream) => stream.codec_type === "video");
  if (!videoStreams.length) {
    const noVideo = new Error("الملف لا يحتوي على مسار فيديو صالح.");
    noVideo.statusCode = 415;
    throw noVideo;
  }
  const durations = [
    Number(metadata.format?.duration),
    ...streams.map((stream) => Number(stream.duration)),
  ].filter(Number.isFinite);
  if (!durations.length) {
    const unknownDuration = new Error("تعذر التحقق من مدة الفيديو.");
    unknownDuration.statusCode = 415;
    throw unknownDuration;
  }
  if (Math.max(...durations) > 30) {
    const tooLong = new Error("مدة الفيديو يجب ألا تتجاوز 30 ثانية.");
    tooLong.statusCode = 413;
    throw tooLong;
  }
}

function removeUploadedFile(file) {
  if (file) fs.promises.unlink(file.path).catch((error) => console.error("تعذر حذف ملف مرفوض:", error.message));
}

function rejectCrossOrigin(request, response, next) {
  const origin = request.get("origin");
  if (origin && origin !== appOrigin) {
    response.status(403).json({ error: "مصدر الطلب غير مسموح." });
    return;
  }
  next();
}

async function authenticate(request, response, next) {
  try {
    const cookie = request.headers.cookie || "";
    const token = cookie.split(";").map((part) => part.trim()).find((part) => part.startsWith("wasal_session="))?.slice("wasal_session=".length);
    if (!token) {
      response.status(401).json({ error: "سجّل الدخول للمتابعة." });
      return;
    }
    const result = await pool.query(
      `SELECT u.id, u.display_name, u.email, u.role, u.status
       FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = $1 AND s.expires_at > NOW()`,
      [hash(decodeURIComponent(token))],
    );
    const user = result.rows[0];
    if (!user || user.status !== "active") {
      response.clearCookie("wasal_session", cookieOptions());
      response.status(401).json({ error: "الجلسة غير صالحة. سجّل الدخول مجددًا." });
      return;
    }
    request.user = user;
    next();
  } catch (error) {
    next(error);
  }
}

function requireAdmin(request, response, next) {
  if (request.user?.role !== "admin") {
    response.status(403).json({ error: "هذه الصفحة للمسؤولين فقط." });
    return;
  }
  next();
}

function cookieOptions() {
  return {
    httpOnly: true,
    sameSite: "strict",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: sessionDurationMs,
  };
}

async function createSession(response, userId) {
  const token = crypto.randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + sessionDurationMs);
  await pool.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)", [hash(token), userId, expiresAt]);
  response.cookie("wasal_session", token, cookieOptions());
}

const authAttempts = new Map();
function limitAuthAttempts(request, response, next) {
  const now = Date.now();
  const key = request.ip;
  const attempt = authAttempts.get(key);
  if (attempt && attempt.until > now && attempt.count >= 20) {
    response.status(429).json({ error: "محاولات كثيرة. حاول بعد قليل." });
    return;
  }
  authAttempts.set(key, attempt && attempt.until > now
    ? { count: attempt.count + 1, until: attempt.until }
    : { count: 1, until: now + 15 * 60 * 1000 });
  next();
}

app.get("/api/health", async (_request, response, next) => {
  try {
    await pool.query("SELECT 1");
    response.json({ status: "ok" });
  } catch (error) {
    next(error);
  }
});

app.post("/api/auth/register", rejectCrossOrigin, limitAuthAttempts, async (request, response, next) => {
  try {
    const { name, email, password } = request.body || {};
    if (typeof name !== "string" || name.trim().length < 2 || name.trim().length > 80 ||
        !validEmail(email) || typeof password !== "string" || password.length < 12 || password.length > 200) {
      response.status(400).json({ error: "أدخلي اسمًا وبريدًا صالحًا، وكلمة مرور من 12 حرفًا على الأقل." });
      return;
    }
    const normalizedEmail = email.trim().toLowerCase();
    const result = await pool.query(
      "INSERT INTO users (display_name, email, password_hash) VALUES ($1, $2, $3) RETURNING id, display_name, role",
      [name.trim(), normalizedEmail, passwordHash(password)],
    );
    const user = result.rows[0];
    await createSession(response, user.id);
    response.status(201).json({ user: publicUser(user) });
  } catch (error) {
    if (error.code === "23505") {
      response.status(409).json({ error: "هذا البريد مسجّل بالفعل." });
      return;
    }
    next(error);
  }
});

app.post("/api/auth/login", rejectCrossOrigin, limitAuthAttempts, async (request, response, next) => {
  try {
    const { email, password } = request.body || {};
    if (!validEmail(email) || typeof password !== "string") {
      response.status(400).json({ error: "تحققي من البريد وكلمة المرور." });
      return;
    }
    const result = await pool.query(
      "SELECT id, display_name, password_hash, role, status FROM users WHERE email = $1",
      [email.trim().toLowerCase()],
    );
    const user = result.rows[0];
    if (!user || !verifyPassword(password, user.password_hash) || user.status !== "active") {
      response.status(401).json({ error: "البريد أو كلمة المرور غير صحيحة، أو أن الحساب موقوف." });
      return;
    }
    await createSession(response, user.id);
    response.json({ user: publicUser(user) });
  } catch (error) {
    next(error);
  }
});

app.post("/api/auth/logout", rejectCrossOrigin, authenticate, async (request, response, next) => {
  try {
    const token = request.headers.cookie.split(";").map((part) => part.trim()).find((part) => part.startsWith("wasal_session=")).slice("wasal_session=".length);
    await pool.query("DELETE FROM sessions WHERE token_hash = $1", [hash(decodeURIComponent(token))]);
    response.clearCookie("wasal_session", cookieOptions());
    response.status(204).end();
  } catch (error) {
    next(error);
  }
});

app.get("/api/auth/me", authenticate, (request, response) => {
  response.json({ user: publicUser(request.user) });
});

async function attachOptionalUser(request, _response, next) {
  try {
    const cookie = request.headers.cookie || "";
    const token = cookie.split(";").map((part) => part.trim()).find((part) => part.startsWith("wasal_session="))?.slice("wasal_session=".length);
    if (token) {
      const result = await pool.query(
        `SELECT u.id, u.display_name, u.email, u.role, u.status
         FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = $1 AND s.expires_at > NOW() AND u.status = 'active'`,
        [hash(decodeURIComponent(token))],
      );
      request.user = result.rows[0] || null;
    }
    next();
  } catch (error) {
    next(error);
  }
}

app.get("/api/posts", attachOptionalUser, async (request, response, next) => {
  try {
    const result = await pool.query(
      `SELECT p.id, p.user_id, p.caption, p.media_url, p.media_type, p.created_at,
              u.display_name AS author_name,
              COALESCE(r.likes, 0)::int AS likes, COALESCE(r.loves, 0)::int AS loves,
              COALESCE(r.angry, 0)::int AS angry, COALESCE(c.comment_count, 0)::int AS comment_count,
              COALESCE(c.comments, '[]'::json) AS comments, mine.kind AS my_reaction
       FROM posts p
       JOIN users u ON u.id = p.user_id AND u.status = 'active'
       LEFT JOIN LATERAL (
         SELECT COUNT(*) FILTER (WHERE kind = 'like') AS likes,
                COUNT(*) FILTER (WHERE kind = 'love') AS loves,
                COUNT(*) FILTER (WHERE kind = 'angry') AS angry
         FROM reactions WHERE post_id = p.id
       ) r ON TRUE
       LEFT JOIN LATERAL (
         SELECT
           (SELECT COUNT(*) FROM comments c
            JOIN users cu ON cu.id = c.user_id AND cu.status = 'active'
            WHERE c.post_id = p.id AND c.status = 'active') AS comment_count,
           (SELECT json_agg(json_build_object('name', recent.display_name, 'text', recent.body)
                            ORDER BY recent.created_at)
            FROM (
              SELECT c.body, c.created_at, cu.display_name
              FROM comments c JOIN users cu ON cu.id = c.user_id AND cu.status = 'active'
              WHERE c.post_id = p.id AND c.status = 'active'
              ORDER BY c.created_at DESC LIMIT 20
            ) recent) AS comments
       ) c ON TRUE
       LEFT JOIN reactions mine ON mine.post_id = p.id AND mine.user_id = $1
       WHERE p.status = 'active'
       ORDER BY p.created_at DESC LIMIT 50`,
      [request.user?.id || null],
    );
    response.json({ posts: result.rows });
  } catch (error) {
    next(error);
  }
});

app.post("/api/posts", rejectCrossOrigin, authenticate, mediaUpload.single("media"), async (request, response, next) => {
  try {
    const caption = typeof request.body.caption === "string" ? request.body.caption.trim() : "";
    if (caption.length > 2000 || (!caption && !request.file)) {
      removeUploadedFile(request.file);
      response.status(400).json({ error: "اكتبي وصفًا أو أرفقي صورة/فيديو، وبحد أقصى 2000 حرف." });
      return;
    }
    if (request.file?.mimetype.startsWith("video/")) await validateVideoDuration(request.file.path);
    const mediaUrl = request.file ? `/uploads/${request.file.filename}` : null;
    const mediaType = request.file ? (request.file.mimetype.startsWith("image/") ? "image" : "video") : null;
    const result = await pool.query(
      `INSERT INTO posts (user_id, caption, media_url, media_type)
       VALUES ($1, $2, $3, $4) RETURNING id, user_id, caption, media_url, media_type, created_at`,
      [request.user.id, caption, mediaUrl, mediaType],
    );
    response.status(201).json({ post: result.rows[0] });
  } catch (error) {
    removeUploadedFile(request.file);
    next(error);
  }
});

app.put("/api/posts/:id/reaction", rejectCrossOrigin, authenticate, async (request, response, next) => {
  try {
    const { kind } = request.body || {};
    if (!["like", "love", "angry", null].includes(kind)) {
      response.status(400).json({ error: "نوع التفاعل غير صالح." });
      return;
    }
    const post = await pool.query("SELECT id FROM posts WHERE id = $1 AND status = 'active'", [request.params.id]);
    if (!post.rowCount) {
      response.status(404).json({ error: "المنشور غير موجود." });
      return;
    }
    if (kind === null) await pool.query("DELETE FROM reactions WHERE post_id = $1 AND user_id = $2", [request.params.id, request.user.id]);
    else await pool.query(
      `INSERT INTO reactions (post_id, user_id, kind) VALUES ($1, $2, $3)
       ON CONFLICT (post_id, user_id) DO UPDATE SET kind = EXCLUDED.kind`,
      [request.params.id, request.user.id, kind],
    );
    response.status(204).end();
  } catch (error) {
    next(error);
  }
});

app.post("/api/posts/:id/comments", rejectCrossOrigin, authenticate, async (request, response, next) => {
  try {
    const body = typeof request.body.body === "string" ? request.body.body.trim() : "";
    if (!body || body.length > 500) {
      response.status(400).json({ error: "التعليق مطلوب وبحد أقصى 500 حرف." });
      return;
    }
    const result = await pool.query(
      `INSERT INTO comments (post_id, user_id, body)
       SELECT p.id, $2, $3 FROM posts p WHERE p.id = $1 AND p.status = 'active'
       RETURNING id, body, created_at`,
      [request.params.id, request.user.id, body],
    );
    if (!result.rowCount) {
      response.status(404).json({ error: "المنشور غير موجود." });
      return;
    }
    response.status(201).json({ comment: { ...result.rows[0], name: request.user.display_name } });
  } catch (error) {
    next(error);
  }
});

app.post("/api/reports", rejectCrossOrigin, authenticate, async (request, response, next) => {
  try {
    const { targetType, targetId, reason, details = "" } = request.body || {};
    const reasons = ["spam", "harassment", "violence", "inappropriate", "other"];
    if (!["user", "post"].includes(targetType) || typeof targetId !== "string" ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(targetId) || !reasons.includes(reason) ||
        typeof details !== "string" || details.length > 500) {
      response.status(400).json({ error: "بيانات البلاغ غير مكتملة أو غير صالحة." });
      return;
    }
    const table = targetType === "user" ? "users" : "posts";
    const exists = await pool.query(`SELECT id FROM ${table} WHERE id = $1`, [targetId]);
    if (!exists.rowCount || (targetType === "user" && targetId === request.user.id)) {
      response.status(404).json({ error: "المحتوى أو الحساب غير موجود." });
      return;
    }
    await pool.query(
      `INSERT INTO reports (reporter_id, target_type, target_id, reason, details)
       VALUES ($1, $2, $3, $4, $5) ON CONFLICT (reporter_id, target_type, target_id, status) DO NOTHING`,
      [request.user.id, targetType, targetId, reason, details.trim()],
    );
    response.status(201).json({ message: "تم إرسال البلاغ للمراجعة." });
  } catch (error) {
    next(error);
  }
});

app.get("/api/admin/users", authenticate, requireAdmin, async (request, response, next) => {
  try {
    const query = typeof request.query.q === "string" ? request.query.q.trim().slice(0, 100) : "";
    const result = await pool.query(
      `SELECT id, display_name, email, role, status, created_at
       FROM users WHERE display_name ILIKE $1 OR email ILIKE $1
       ORDER BY created_at DESC LIMIT 200`,
      [`%${query}%`],
    );
    response.json({ users: result.rows });
  } catch (error) {
    next(error);
  }
});

app.patch("/api/admin/users/:id/status", rejectCrossOrigin, authenticate, requireAdmin, async (request, response, next) => {
  try {
    const { status } = request.body || {};
    if (!["active", "suspended"].includes(status)) {
      response.status(400).json({ error: "حالة الحساب غير صالحة." });
      return;
    }
    if (request.params.id === request.user.id) {
      response.status(400).json({ error: "لا يمكنك تغيير حالة حسابك." });
      return;
    }
    const result = await pool.query(
      "UPDATE users SET status = $1 WHERE id = $2 AND role <> 'admin' RETURNING id, status",
      [status, request.params.id],
    );
    if (!result.rowCount) {
      response.status(404).json({ error: "الحساب غير موجود أو لا يمكن إيقافه." });
      return;
    }
    if (status === "suspended") await pool.query("DELETE FROM sessions WHERE user_id = $1", [request.params.id]);
    response.json({ user: result.rows[0] });
  } catch (error) {
    next(error);
  }
});

app.get("/api/admin/reports", authenticate, requireAdmin, async (request, response, next) => {
  try {
    const status = request.query.status === "all" ? null : "pending";
    const result = await pool.query(
      `SELECT r.id, r.target_type, r.target_id, r.reason, r.details, r.status, r.created_at,
              reporter.display_name AS reporter_name,
              CASE WHEN r.target_type = 'user' THEN target_user.display_name ELSE post_author.display_name END AS target_name,
              CASE WHEN r.target_type = 'post' THEN p.caption ELSE NULL END AS target_caption
       FROM reports r
       JOIN users reporter ON reporter.id = r.reporter_id
       LEFT JOIN users target_user ON r.target_type = 'user' AND target_user.id = r.target_id
       LEFT JOIN posts p ON r.target_type = 'post' AND p.id = r.target_id
       LEFT JOIN users post_author ON post_author.id = p.user_id
       WHERE $1::text IS NULL OR r.status = $1
       ORDER BY r.created_at DESC LIMIT 250`,
      [status],
    );
    response.json({ reports: result.rows });
  } catch (error) {
    next(error);
  }
});

app.patch("/api/admin/reports/:id", rejectCrossOrigin, authenticate, requireAdmin, async (request, response, next) => {
  const client = await pool.connect();
  try {
    const { action } = request.body || {};
    if (!["dismiss", "remove_post", "suspend_user"].includes(action)) {
      response.status(400).json({ error: "إجراء المراجعة غير صالح." });
      return;
    }
    await client.query("BEGIN");
    const found = await client.query("SELECT * FROM reports WHERE id = $1 AND status = 'pending' FOR UPDATE", [request.params.id]);
    const report = found.rows[0];
    if (!report) {
      await client.query("ROLLBACK");
      response.status(404).json({ error: "البلاغ غير موجود أو تمت مراجعته." });
      return;
    }
    if (action === "remove_post" && report.target_type !== "post") {
      await client.query("ROLLBACK");
      response.status(400).json({ error: "لا يمكن إزالة منشور من بلاغ عن حساب." });
        
        return;
      }

      if (action === "remove_post") {
        await client.query("DELETE FROM posts WHERE id = $1", [report.target_id]);
      } else if (action === "suspend_user") {
        await client.query("UPDATE users SET status = 'suspended' WHERE id = $1", [report.target_id]);
      }

      await client.query(
        "UPDATE reports SET status = 'reviewed', reviewed_at = NOW() WHERE id = $1",
        [request.params.id]
      );

      await client.query("COMMIT");
      return response.json({ ok: true });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      return next(error);
    } finally {
      client.release();
    }
  }
);

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

app.get("/api/ads", attachOptionalUser, async (_request, response, next) => {
  try {
    const result = await pool.query(
      `SELECT a.id, a.owner_id, a.title, a.description, a.category, a.phone, a.link_url,
              a.media_url, a.media_type, a.views_count, a.clicks_count, a.created_at,
              u.display_name AS owner_name
       FROM ads a JOIN users u ON u.id = a.owner_id
       WHERE a.status = 'approved'
         AND a.starts_at <= NOW()
         AND a.expires_at > NOW()
         AND u.status = 'active'
       ORDER BY a.created_at DESC LIMIT 30`,
    );
    response.json({ ads: result.rows });
  } catch (error) {
    next(error);
  }
});

app.post("/api/ads", rejectCrossOrigin, authenticate, mediaUpload.single("media"), async (request, response, next) => {
  try {
    const title = typeof request.body?.title === "string" ? request.body.title.trim() : "";
    const description = typeof request.body?.description === "string" ? request.body.description.trim() : "";
    const category = typeof request.body?.category === "string" ? request.body.category.trim() : "";
    const phone = typeof request.body?.phone === "string" ? request.body.phone.trim() : "";
    const rawLink = typeof request.body?.link_url === "string" ? request.body.link_url.trim() : "";
    const linkUrl = rawLink || null;
    const categories = ["مطاعم", "عقارات", "سيارات", "تسوق", "خدمات", "وظائف", "تعليم", "عروض", "أخرى"];
    if (title.length < 3 || title.length > 120 || description.length > 2000 ||
        !categories.includes(category) || phone.length > 30 ||
        (linkUrl && !/^https?:\/\//i.test(linkUrl))) {
      removeUploadedFile(request.file);
      return response.status(400).json({ error: "راجع عنوان الإعلان وصنفه ورابط الموقع." });
    }
    const mediaUrl = request.file ? `/uploads/${request.file.filename}` : null;
    const mediaType = request.file
      ? (request.file.mimetype.startsWith("video/") ? "video" : "image")
      : null;
    if (mediaType === "video") await validateVideoDuration(request.file.path);
    const result = await pool.query(
      `INSERT INTO ads (owner_id, title, description, category, phone, link_url, media_url, media_type)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       RETURNING id, title, description, category, phone, link_url, media_url, media_type, status, expires_at, created_at`,
      [request.user.id, title, description, category, phone, linkUrl, mediaUrl, mediaType],
    );
    response.status(201).json({ ad: result.rows[0], message: "تم إرسال الإعلان للمراجعة." });
  } catch (error) {
    removeUploadedFile(request.file);
    next(error);
  }
});

app.delete("/api/ads/:id", rejectCrossOrigin, authenticate, async (request, response, next) => {
  try {
    if (!uuidPattern.test(request.params.id)) return response.status(400).json({ error: "الإعلان غير صالح." });
    const result = await pool.query(
      "DELETE FROM ads WHERE id = $1 AND owner_id = $2 RETURNING id",
      [request.params.id, request.user.id],
    );
    if (!result.rowCount) return response.status(404).json({ error: "الإعلان غير موجود أو لا يمكنك حذفه." });
    response.status(204).end();
  } catch (error) {
    next(error);
  }
});

app.get("/api/ads/mine", authenticate, async (request, response, next) => {
  try {
    const result = await pool.query(
      `SELECT id, title, description, category, phone, link_url, media_url, media_type,
              status, starts_at, expires_at, views_count, clicks_count, created_at
       FROM ads WHERE owner_id = $1 ORDER BY created_at DESC`,
      [request.user.id],
    );
    response.json({ ads: result.rows });
  } catch (error) {
    next(error);
  }
});

app.post("/api/ads/:id/view", async (request, response, next) => {
  try {
    await pool.query("UPDATE ads SET views_count = views_count + 1 WHERE id = $1 AND status = 'approved'", [request.params.id]);
    response.status(204).end();
  } catch (error) {
    next(error);
  }
});

app.post("/api/ads/:id/click", rejectCrossOrigin, async (request, response, next) => {
  try {
    await pool.query("UPDATE ads SET clicks_count = clicks_count + 1 WHERE id = $1 AND status = 'approved'", [request.params.id]);
    response.status(204).end();
  } catch (error) {
    next(error);
  }
});

app.get("/api/admin/ads", authenticate, requireAdmin, async (request, response, next) => {
  try {
    const status = request.query.status || "pending";
    const result = await pool.query(
      `SELECT a.*, u.display_name AS owner_name
       FROM ads a JOIN users u ON u.id = a.owner_id
       WHERE ($1 = 'all' OR a.status = $1)
       ORDER BY a.created_at DESC`,
      [status],
    );
    response.json({ ads: result.rows });
  } catch (error) {
    next(error);
  }
});

app.patch("/api/admin/ads/:id", rejectCrossOrigin, authenticate, requireAdmin, async (request, response, next) => {
  try {
    const action = request.body?.action;
    if (!["approve", "reject", "expire"].includes(action)) {
      return response.status(400).json({ error: "الإجراء غير صالح." });
    }
    const status = action === "approve" ? "approved" : action === "reject" ? "rejected" : "expired";
    const result = await pool.query(
      `UPDATE ads SET status = $1, reviewed_by = $2, reviewed_at = NOW(),
              starts_at = CASE WHEN $1 = 'approved' THEN NOW() ELSE starts_at END
       WHERE id = $3
       RETURNING id, status`,
      [status, request.user.id, request.params.id],
    );
    if (!result.rowCount) return response.status(404).json({ error: "الإعلان غير موجود." });
    response.json({ ad: result.rows[0] });
  } catch (error) {
    next(error);
  }
});

app.get("/api/friends/suggestions", authenticate, async (request, response, next) => {
  try {
    const result = await pool.query(
      `SELECT u.id, u.display_name
       FROM users u
       WHERE u.id <> $1 AND u.status = 'active'
         AND NOT EXISTS (
           SELECT 1 FROM friendships f
           WHERE (f.requester_id = $1 AND f.addressee_id = u.id)
              OR (f.requester_id = u.id AND f.addressee_id = $1)
         )
       ORDER BY u.created_at DESC LIMIT 10`,
      [request.user.id],
    );
    response.json({ users: result.rows });
  } catch (error) {
    next(error);
  }
});

app.post("/api/friends/:id", rejectCrossOrigin, authenticate, async (request, response, next) => {
  try {
    if (!uuidPattern.test(request.params.id)) return response.status(400).json({ error: "المستخدم غير صالح." });
    if (request.params.id === request.user.id) return response.status(400).json({ error: "لا يمكنك إضافة نفسك." });
    const reverse = await pool.query(
      "SELECT status FROM friendships WHERE requester_id = $1 AND addressee_id = $2",
      [request.params.id, request.user.id],
    );
    if (reverse.rows[0]?.status === "accepted") return response.json({ friendship: "accepted" });
    if (reverse.rowCount) {
      await pool.query(
        "UPDATE friendships SET status = 'accepted' WHERE requester_id = $1 AND addressee_id = $2",
        [request.params.id, request.user.id],
      );
      return response.json({ friendship: "accepted" });
    }
    await pool.query(
      `INSERT INTO friendships (requester_id, addressee_id, status)
       VALUES ($1, $2, 'pending')
       ON CONFLICT (requester_id, addressee_id) DO NOTHING`,
      [request.user.id, request.params.id],
    );
    response.status(201).json({ friendship: "pending" });
  } catch (error) {
    if (error.code === "23503") return response.status(404).json({ error: "المستخدم غير موجود." });
    next(error);
  }
});

app.delete("/api/friends/:id", rejectCrossOrigin, authenticate, async (request, response, next) => {
  await pool.query(
    `DELETE FROM friendships
     WHERE (requester_id = $1 AND addressee_id = $2)
        OR (requester_id = $2 AND addressee_id = $1)`,
    [request.user.id, request.params.id],
  );
  response.status(204).end();
});

app.get("/api/conversations", authenticate, async (request, response, next) => {
  try {
    const result = await pool.query(
      `SELECT u.id, u.display_name,
              m.body AS last_message, m.created_at AS last_message_at
       FROM users u
       JOIN friendships f ON
         ((f.requester_id = $1 AND f.addressee_id = u.id)
          OR (f.requester_id = u.id AND f.addressee_id = $1))
         AND f.status = 'accepted'
       LEFT JOIN LATERAL (
         SELECT body, created_at
         FROM messages
         WHERE (sender_id = $1 AND receiver_id = u.id)
            OR (sender_id = u.id AND receiver_id = $1)
         ORDER BY created_at DESC LIMIT 1
       ) m ON TRUE
       WHERE u.id <> $1 AND u.status = 'active'
       ORDER BY m.created_at DESC NULLS LAST, u.display_name ASC`,
      [request.user.id],
    );
    response.json({ conversations: result.rows });
  } catch (error) {
    next(error);
  }
});

app.get("/api/messages/:id", authenticate, async (request, response, next) => {
  try {
    if (!uuidPattern.test(request.params.id)) return response.status(400).json({ error: "المستخدم غير صالح." });
    const result = await pool.query(
      `SELECT id, sender_id, receiver_id, body, created_at
       FROM messages
       WHERE (sender_id = $1 AND receiver_id = $2)
          OR (sender_id = $2 AND receiver_id = $1)
       ORDER BY created_at ASC LIMIT 100`,
      [request.user.id, request.params.id],
    );
    await pool.query(
      "UPDATE messages SET read_at = NOW() WHERE sender_id = $1 AND receiver_id = $2 AND read_at IS NULL",
      [request.params.id, request.user.id],
    );
    response.json({ messages: result.rows });
  } catch (error) {
    next(error);
  }
});

app.post("/api/messages/:id", rejectCrossOrigin, authenticate, async (request, response, next) => {
  try {
    if (!uuidPattern.test(request.params.id)) return response.status(400).json({ error: "المستخدم غير صالح." });
    const body = typeof request.body?.body === "string" ? request.body.body.trim() : "";
    if (!body || body.length > 2000) return response.status(400).json({ error: "نص الرسالة مطلوب وبحد أقصى 2000 حرف." });
    const friendship = await pool.query(
      `SELECT 1 FROM friendships
       WHERE status = 'accepted'
         AND ((requester_id = $1 AND addressee_id = $2)
           OR (requester_id = $2 AND addressee_id = $1))`,
      [request.user.id, request.params.id],
    );
    if (!friendship.rowCount) return response.status(403).json({ error: "الرسائل متاحة للأصدقاء المقبولين فقط." });
    const result = await pool.query(
      "INSERT INTO messages (sender_id, receiver_id, body) VALUES ($1, $2, $3) RETURNING id, sender_id, receiver_id, body, created_at",
      [request.user.id, request.params.id, body],
    );
    response.status(201).json({ message: result.rows[0] });
  } catch (error) {
    next(error);
  }
});

app.get("/api/stories", attachOptionalUser, async (_request, response, next) => {
  try {
    const result = await pool.query(
      `SELECT s.id, s.user_id, s.media_url, s.media_type, s.created_at, s.expires_at,
              u.display_name AS author_name
       FROM stories s JOIN users u ON u.id = s.user_id
       WHERE s.expires_at > NOW() AND u.status = 'active'
       ORDER BY s.created_at DESC LIMIT 30`,
    );
    response.json({ stories: result.rows });
  } catch (error) {
    next(error);
  }
});

app.post("/api/stories", rejectCrossOrigin, authenticate, mediaUpload.single("media"), async (request, response, next) => {
  try {
    if (!request.file) return response.status(400).json({ error: "ارفع صورة أو فيديو للحظة." });
    const mediaType = request.file.mimetype.startsWith("video/") ? "video" : "image";
    if (mediaType === "video") await validateVideoDuration(request.file.path);
    const result = await pool.query(
      `INSERT INTO stories (user_id, media_url, media_type)
       VALUES ($1, $2, $3)
       RETURNING id, user_id, media_url, media_type, created_at, expires_at`,
      [request.user.id, `/uploads/${request.file.filename}`, mediaType],
    );
    response.status(201).json({ story: result.rows[0] });
  } catch (error) {
    removeUploadedFile(request.file);
    next(error);
  }
});

const PORT = process.env.PORT || 3000;
app.use(express.static(__dirname));
app.get("/app.js", (_req, res) => {
  res.sendFile(path.join(__dirname, "app.js"));
});

app.get("/", (_req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});

async function start() {
  try {
    await initializeDatabase();
    app.listen(PORT, () => {
      console.log(`Wasla listening on port ${PORT}`);
    });
  } catch (error) {
    console.error("Failed to initialize Wasla:", error);
    await pool.end();
    process.exitCode = 1;
  }
}

void start();
