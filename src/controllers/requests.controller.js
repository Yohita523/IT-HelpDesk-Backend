// src/controllers/requests.controller.js
const { body, param, validationResult } = require("express-validator");
const requestService = require("../services/requests.service");


const validateCreate = [
  body("note").optional().isString(),
  body("lines").isArray({ min: 1 }),
  body("lines.*.item_id").isInt(),
  body("lines.*.qty").isInt({ min: 1 }),
  body("lines.*.note").optional().isString(),
];

const validateIdParam = [param("id").isInt()];

async function create(req, res) {
  const errors = validationResult(req);
  if (!errors.isEmpty())
    return res.status(400).json({ message: "ข้อมูลไม่ถูกต้อง", errors: errors.array() });

  const result = await requestService.createRequest(req.user, req.body);
  if (!result.ok) return res.status(result.status || 400).json({ message: result.message });

  return res.status(result.status).json(result.data);
}

async function approve(req, res) {
  const errors = validationResult(req);
  if (!errors.isEmpty()) return res.status(400).json({ message: "id ไม่ถูกต้อง" });

  const requestId = Number(req.params.id);
  const result = await requestService.approveRequest(req.user, requestId);

  if (!result.ok) return res.status(result.status || 400).json({ message: result.message });
  return res.status(result.status).json(result.data);
}

async function list(req, res) {
  const rows = await requestService.listRequests(req.user);
  return res.json(rows);
}

async function getById(req, res) {
  const errors = validationResult(req);
  if (!errors.isEmpty()) return res.status(400).json({ message: "id ไม่ถูกต้อง" });

  const requestId = Number(req.params.id);
  const result = await requestService.getRequestById(req.user, requestId);

  if (!result.ok) return res.status(result.status || 400).json({ message: result.message });
  return res.status(result.status).json(result.data);
}

const validateReject = [
  param("id").isInt(),
  body("reason").isString().trim().notEmpty().isLength({ max: 500 }),
];

async function reject(req, res) {
  const errors = validationResult(req);
  if (!errors.isEmpty())
    return res.status(400).json({ message: "ข้อมูลไม่ถูกต้อง", errors: errors.array() });

  const requestId = Number(req.params.id);
  const { reason } = req.body;

  const result = await requestService.rejectRequest(req.user, requestId, reason);
  if (!result.ok) return res.status(result.status || 400).json({ message: result.message });

  return res.status(result.status).json(result.data);
}

module.exports = {
  validateCreate,
  validateIdParam,
  create,
  approve,
  list,
  // เพิ่มใหม่
  getById,
  validateReject,
  reject,
};

