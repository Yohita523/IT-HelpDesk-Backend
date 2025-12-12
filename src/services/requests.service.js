// src/services/requests.service.js
const { pool, getNextRequestRunningForToday } = require("../models/request.model");
const { formatDateYYYYMMDD, makeRequestNo } = require("../utils/requestNo");
const { pool } = require("../models/request.model");

function normalizeLines(lines) {
  const map = new Map();
  for (const l of lines) {
    const itemId = Number(l.item_id);
    const qty = Number(l.qty);
    if (!itemId || qty <= 0) continue;
    const prev = map.get(itemId) || { item_id: itemId, qty: 0, note: null };
    prev.qty += qty;
    prev.note = l.note ?? prev.note;
    map.set(itemId, prev);
  }
  return Array.from(map.values());
}

async function createRequest(user, body) {
  const lines = normalizeLines(body.lines || []);
  if (lines.length === 0) {
    return { ok: false, status: 400, message: "ต้องมีรายการเบิกอย่างน้อย 1 รายการ" };
  }

  const dateStr = formatDateYYYYMMDD(new Date());
  const running = await getNextRequestRunningForToday(dateStr);
  const request_no = makeRequestNo(dateStr, running);

  const isManager = user.role === "MANAGER";

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    const status = isManager ? "APPROVED" : "PENDING";
    const approved_by = isManager ? user.id : null;
    const approved_at = isManager ? new Date() : null;

    const [reqResult] = await conn.execute(
      `INSERT INTO item_requests
        (request_no, requested_by, requester_role_snapshot, status, note, approved_by, approved_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [request_no, user.id, user.role, status, body.note ?? null, approved_by, approved_at]
    );
    const requestId = reqResult.insertId;

    for (const l of lines) {
      await conn.execute(
        `INSERT INTO item_request_lines (request_id, item_id, qty, note)
         VALUES (?, ?, ?, ?)`,
        [requestId, l.item_id, l.qty, l.note ?? null]
      );
    }

    if (isManager) {
      for (const l of lines) {
        const [rows] = await conn.execute(
          `SELECT current_qty
           FROM stock_items
           WHERE id = ? AND is_active = 1
           FOR UPDATE`,
          [l.item_id]
        );
        if (!rows[0]) {
          await conn.rollback();
          return { ok: false, status: 400, message: `ไม่พบสินค้าใน stock (id=${l.item_id})` };
        }
        const currentQty = Number(rows[0].current_qty);
        if (currentQty < l.qty) {
          await conn.rollback();
          return {
            ok: false,
            status: 400,
            message: `สต็อกไม่พอ (item_id=${l.item_id}) เหลือ ${currentQty} ต้องการ ${l.qty}`,
          };
        }

        await conn.execute(
          `UPDATE stock_items
           SET current_qty = current_qty - ?, updated_at = CURRENT_TIMESTAMP
           WHERE id = ?`,
          [l.qty, l.item_id]
        );

        await conn.execute(
          `INSERT INTO stock_transactions
           (item_id, action, qty, ref_type, ref_id, note, created_by)
           VALUES (?, 'OUT', ?, 'REQUEST', ?, ?, ?)`,
          [l.item_id, l.qty, requestId, `auto-approved by manager`, user.id]
        );
      }
    }

    await conn.commit();
    return { ok: true, status: 201, data: { id: requestId, request_no, status, autoApproved: isManager } };
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
}

/**
 * ADMIN approve: ต้องเป็น PENDING เท่านั้น
 * แล้วตัด stock + สร้าง stock_transactions (OUT) แบบ transaction
 */
async function approveRequest(adminUser, requestId) {
  if (adminUser.role !== "ADMIN") return { ok: false, status: 403, message: "Forbidden" };

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    // lock request row
    const [reqRows] = await conn.execute(
      `SELECT id, status
       FROM item_requests
       WHERE id = ?
       FOR UPDATE`,
      [requestId]
    );
    if (!reqRows[0]) {
      await conn.rollback();
      return { ok: false, status: 404, message: "ไม่พบคำขอเบิก" };
    }
    if (reqRows[0].status !== "PENDING") {
      await conn.rollback();
      return { ok: false, status: 400, message: `ไม่สามารถอนุมัติได้ (status=${reqRows[0].status})` };
    }

    // ดึง lines
    const [lines] = await conn.execute(
      `SELECT item_id, qty
       FROM item_request_lines
       WHERE request_id = ?`,
      [requestId]
    );
    if (lines.length === 0) {
      await conn.rollback();
      return { ok: false, status: 400, message: "คำขอนี้ไม่มีรายการสินค้า" };
    }

    // ตัด stock + tx
    for (const l of lines) {
      const itemId = Number(l.item_id);
      const qty = Number(l.qty);

      const [stockRows] = await conn.execute(
        `SELECT current_qty
         FROM stock_items
         WHERE id = ? AND is_active = 1
         FOR UPDATE`,
        [itemId]
      );
      if (!stockRows[0]) {
        await conn.rollback();
        return { ok: false, status: 400, message: `ไม่พบสินค้าใน stock (id=${itemId})` };
      }

      const currentQty = Number(stockRows[0].current_qty);
      if (currentQty < qty) {
        await conn.rollback();
        return { ok: false, status: 400, message: `สต็อกไม่พอ (item_id=${itemId}) เหลือ ${currentQty} ต้องการ ${qty}` };
      }

      await conn.execute(
        `UPDATE stock_items
         SET current_qty = current_qty - ?, updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`,
        [qty, itemId]
      );

      await conn.execute(
        `INSERT INTO stock_transactions
         (item_id, action, qty, ref_type, ref_id, note, created_by)
         VALUES (?, 'OUT', ?, 'REQUEST', ?, ?, ?)`,
        [itemId, qty, requestId, `approved by admin`, adminUser.id]
      );
    }

    // update request status
    await conn.execute(
      `UPDATE item_requests
       SET status='APPROVED', approved_by=?, approved_at=CURRENT_TIMESTAMP, updated_at=CURRENT_TIMESTAMP
       WHERE id=?`,
      [adminUser.id, requestId]
    );

    await conn.commit();
    return { ok: true, status: 200, data: { id: requestId, status: "APPROVED" } };
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
}

/**
 * List requests:
 * - ADMIN: เห็นทั้งหมด
 * - EMPLOYEE/MANAGER: เห็นของตัวเองเท่านั้น
 * default limit 200
 */
async function listRequests(user) {
  if (user.role === "ADMIN") {
    const [rows] = await pool.execute(
      `SELECT r.id, r.request_no, r.requested_by, u.username AS requested_by_username,
              r.requester_role_snapshot, r.status, r.note,
              r.approved_by, au.username AS approved_by_username,
              r.approved_at, r.created_at, r.updated_at
       FROM item_requests r
       JOIN users u ON u.id = r.requested_by
       LEFT JOIN users au ON au.id = r.approved_by
       ORDER BY r.created_at DESC
       LIMIT 200`
    );
    return rows;
  }

  const [rows] = await pool.execute(
    `SELECT id, request_no, requested_by, requester_role_snapshot, status, note,
            approved_by, approved_at, created_at, updated_at
     FROM item_requests
     WHERE requested_by = ?
     ORDER BY created_at DESC
     LIMIT 200`,
    [user.id]
  );
  return rows;
}

async function getRequestById(user, requestId) {
  // 1) ดึงหัวใบเบิก
  const [headRows] = await pool.execute(
    `SELECT r.id, r.request_no, r.requested_by, u.username AS requested_by_username,
            r.requester_role_snapshot, r.status, r.note,
            r.approved_by, au.username AS approved_by_username,
            r.approved_at, r.created_at, r.updated_at
     FROM item_requests r
     JOIN users u ON u.id = r.requested_by
     LEFT JOIN users au ON au.id = r.approved_by
     WHERE r.id = ?
     LIMIT 1`,
    [requestId]
  );

  const head = headRows[0];
  if (!head) return { ok: false, status: 404, message: "ไม่พบคำขอเบิก" };

  // 2) สิทธิ์การมองเห็น
  if (user.role !== "ADMIN" && head.requested_by !== user.id) {
    return { ok: false, status: 403, message: "Forbidden" };
  }

  // 3) ดึง lines
  const [lineRows] = await pool.execute(
    `SELECT l.id, l.request_id, l.item_id, i.code, i.name, i.unit,
            l.qty, l.note
     FROM item_request_lines l
     JOIN stock_items i ON i.id = l.item_id
     WHERE l.request_id = ?
     ORDER BY l.id ASC`,
    [requestId]
  );

  return { ok: true, status: 200, data: { request: head, lines: lineRows } };
}

/**
 * ADMIN reject: เปลี่ยน status -> REJECTED + เก็บเหตุผลลง note (append)
 * ไม่ต้องตัด stock
 * ทำ transaction + lock row กัน reject ซ้ำ
 */
async function rejectRequest(adminUser, requestId, reason) {
  if (adminUser.role !== "ADMIN") return { ok: false, status: 403, message: "Forbidden" };
  if (!reason || String(reason).trim().length === 0) {
    return { ok: false, status: 400, message: "ต้องส่ง reason" };
  }

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    const [reqRows] = await conn.execute(
      `SELECT id, status, note
       FROM item_requests
       WHERE id = ?
       FOR UPDATE`,
      [requestId]
    );
    if (!reqRows[0]) {
      await conn.rollback();
      return { ok: false, status: 404, message: "ไม่พบคำขอเบิก" };
    }

    const status = reqRows[0].status;
    if (status !== "PENDING") {
      await conn.rollback();
      return { ok: false, status: 400, message: `ปฏิเสธไม่ได้ (status=${status})` };
    }

    const oldNote = reqRows[0].note || "";
    const reasonText = String(reason).trim();
    const newNote =
      oldNote.length > 0
        ? `${oldNote}\n[REJECT_REASON] ${reasonText}`
        : `[REJECT_REASON] ${reasonText}`;

    await conn.execute(
      `UPDATE item_requests
       SET status='REJECTED',
           approved_by=?,
           approved_at=CURRENT_TIMESTAMP,
           note=?,
           updated_at=CURRENT_TIMESTAMP
       WHERE id=?`,
      [adminUser.id, newNote, requestId]
    );

    await conn.commit();
    return { ok: true, status: 200, data: { id: requestId, status: "REJECTED" } };
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
}

module.exports = {
  // ของเดิม
  createRequest,
  approveRequest,
  listRequests,
  // เพิ่มใหม่
  getRequestById,
  rejectRequest,
};

