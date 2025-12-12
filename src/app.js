// src/app.js
require("dotenv").config();
const express = require("express");
const cors = require("cors");

const authRoutes = require("./routes/auth.routes");
const ticketRoutes = require("./routes/tickets.routes");
const requestRoutes = require("./routes/requests.routes");
const stockRoutes = require("./routes/stock.routes");
const userRoutes = require("./routes/users.routes");

const errorMiddleware = require("./middlewares/error.middleware");

const app = express();
app.use(cors());
app.use(express.json());

app.get("/health", (req, res) => res.json({ ok: true }));

app.use("/api/auth", authRoutes);
app.use("/api/tickets", ticketRoutes);
app.use("/api/requests", requestRoutes);
app.use("/api/stock", stockRoutes);
app.use("/api/users", userRoutes);

console.log("authRoutes:", typeof authRoutes);
console.log("ticketRoutes:", typeof ticketRoutes);
console.log("requestRoutes:", typeof requestRoutes);
console.log("stockRoutes:", typeof stockRoutes);
console.log("userRoutes:", typeof userRoutes);


app.use(errorMiddleware);

module.exports = app;
