// src/models/ticket.model.js
const pool = require("../config/db");

async function getNextTicketRunningForToday(dateStr) {
  // dateStr = YYYYMMDD
  const likePrefix = `T${dateStr}-%`;
  const [rows] = await pool.execute(
    `SELECT ticket_no
     FROM tickets
     WHERE ticket_no LIKE ?
     ORDER BY ticket_no DESC
     LIMIT 1`,
    [likePrefix]
  );

  if (!rows[0]) return 1;

  const last = rows[0].ticket_no; // TYYYYMMDD-000123
  const parts = last.split("-");
  const running = Number(parts[1] || "0");
  return running + 1;
}

async function createTicket({ ticket_no, title_public, description_private, category_id, priority, created_by }) {
  const [result] = await pool.execute(
    `INSERT INTO tickets (ticket_no, title_public, description_private, category_id, priority, status, created_by)
     VALUES (?, ?, ?, ?, ?, 'NEW', ?)`,
    [ticket_no, title_public, description_private ?? null, category_id ?? null, priority, created_by]
  );
  return result.insertId;
}

async function findTicketPublicById(ticketId) {
  const [rows] = await pool.execute(
    `SELECT id, ticket_no, title_public, category_id, priority, status, created_at, updated_at
     FROM tickets
     WHERE id = ? LIMIT 1`,
    [ticketId]
  );
  return rows[0] || null;
}

async function findTicketPrivateById(ticketId) {
  const [rows] = await pool.execute(
    `SELECT t.*,
            u.username AS created_by_username,
            a.username AS assigned_to_username
     FROM tickets t
     JOIN users u ON u.id = t.created_by
     LEFT JOIN users a ON a.id = t.assigned_to
     WHERE t.id = ? LIMIT 1`,
    [ticketId]
  );
  return rows[0] || null;
}

async function listTicketsForEmployee() {
  const [rows] = await pool.execute(
    `SELECT id, ticket_no, title_public, priority, status, created_at
     FROM tickets
     ORDER BY created_at DESC
     LIMIT 200`
  );
  return rows;
}

async function listTicketsForAdmin() {
  const [rows] = await pool.execute(
    `SELECT t.id, t.ticket_no, t.title_public, t.description_private, t.category_id,
            t.priority, t.status, t.created_by, t.assigned_to, t.created_at, t.updated_at, t.closed_at
     FROM tickets t
     ORDER BY t.created_at DESC
     LIMIT 500`
  );
  return rows;
}

async function assignTicket(ticketId, adminUserId, assignedToUserId) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    await conn.execute(
      `UPDATE tickets
       SET assigned_to = ?, updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [assignedToUserId, ticketId]
    );

    await conn.execute(
      `INSERT INTO ticket_logs (ticket_id, action, note, created_by)
       VALUES (?, 'ASSIGN', ?, ?)`,
      [ticketId, `assigned_to=${assignedToUserId}`, adminUserId]
    );

    await conn.commit();
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
}

async function changeStatus(ticketId, adminUserId, toStatus, note) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    const [rows] = await conn.execute(
      `SELECT status FROM tickets WHERE id = ? LIMIT 1`,
      [ticketId]
    );
    if (!rows[0]) return { ok: false, message: "ไม่พบ ticket" };

    const fromStatus = rows[0].status;

    await conn.execute(
      `UPDATE tickets
       SET status = ?, updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [toStatus, ticketId]
    );

    await conn.execute(
      `INSERT INTO ticket_logs (ticket_id, action, from_status, to_status, note, created_by)
       VALUES (?, 'STATUS_CHANGE', ?, ?, ?, ?)`,
      [ticketId, fromStatus, toStatus, note ?? null, adminUserId]
    );

    await conn.commit();
    return { ok: true };
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
}

async function closeTicket({ ticketId, adminUserId, work_date, root_cause, fix_summary }) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    const [rows] = await conn.execute(
      `SELECT status FROM tickets WHERE id = ? LIMIT 1`,
      [ticketId]
    );
    if (!rows[0]) return { ok: false, message: "ไม่พบ ticket" };

    await conn.execute(
      `INSERT INTO ticket_close_reports (ticket_id, work_date, root_cause, fix_summary, closed_by)
       VALUES (?, ?, ?, ?, ?)`,
      [ticketId, work_date, root_cause, fix_summary, adminUserId]
    );

    await conn.execute(
      `UPDATE tickets
       SET status = 'DONE', closed_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [ticketId]
    );

    await conn.execute(
      `INSERT INTO ticket_logs (ticket_id, action, from_status, to_status, note, created_by)
       VALUES (?, 'CLOSE', ?, 'DONE', ?, ?)`,
      [ticketId, rows[0].status, 'closed', adminUserId]
    );

    await conn.commit();
    return { ok: true };
  } catch (e) {
    await conn.rollback();
    // ถ้าปิดซ้ำ จะชน PK ticket_close_reports(ticket_id)
    if (String(e?.code) === "ER_DUP_ENTRY") {
      return { ok: false, message: "ticket นี้ถูกปิดไปแล้ว" };
    }
    throw e;
  } finally {
    conn.release();
  }
}

module.exports = {
  getNextTicketRunningForToday,
  createTicket,
  listTicketsForEmployee,
  listTicketsForAdmin,
  findTicketPublicById,
  findTicketPrivateById,
  assignTicket,
  changeStatus,
  closeTicket,
};
