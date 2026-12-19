import jwt from "jsonwebtoken";
import { prisma } from "../db.js";
export async function authenticate(req, res, next) {
  const token = req.headers.authorization?.replace(/^Bearer\s+/i, "");
  if (!token) return res.status(401).json({ error: "Потрібна автентифікація." });
  let payload;
  try { payload = jwt.verify(token, process.env.JWT_SECRET); }
  catch { return res.status(401).json({ error: "Недійсний токен." }); }
  if (payload.kind === "employee") {
    const employee = await prisma.employee.findUnique({ where: { id: BigInt(payload.sub) } });
    if (!employee?.isActive) return res.status(401).json({ error: "Обліковий запис працівника неактивний." });
    req.user = { ...payload, role: employee.role, locationId: String(employee.locationId) };
  } else if (payload.kind === "customer") {
    const customer = await prisma.customer.findUnique({ where: { id: BigInt(payload.sub) } });
    if (!customer || customer.deletedAt) return res.status(401).json({ error: "Обліковий запис покупця неактивний." });
    req.user = payload;
  } else req.user = payload;
  next();
}
export const allowRoles = (...roles) => (req, res, next) => {
  if (!req.user || !roles.includes(req.user.role)) return res.status(403).json({ error: "Недостатньо прав." });
  next();
};
