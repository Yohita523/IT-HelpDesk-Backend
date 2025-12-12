// src/routes/requests.routes.js
const router = require("express").Router();
const auth = require("../middlewares/auth.middleware");
const role = require("../middlewares/role.middleware");
const c = require("../controllers/requests.controller");


router.use(auth);

// list (EMPLOYEE/MANAGER เห็นของตัวเอง / ADMIN เห็นทั้งหมด)
router.get("/", c.list);

// create (EMPLOYEE = PENDING, MANAGER = APPROVED + ตัดสต็อก)
router.post("/", c.validateCreate, c.create);

// approve (ADMIN only)
router.post("/:id/approve", c.validateIdParam, role("ADMIN"), c.approve);

// ปฏิเสธ (ADMIN)
router.post("/:id/reject", c.validateReject, role("ADMIN"), c.reject);

module.exports = router;
