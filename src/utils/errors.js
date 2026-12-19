export class AppError extends Error { constructor(status, message) { super(message); this.status = status; } }
export function errorHandler(err, req, res, next) {
  if (res.headersSent) return next(err);
  const status = err.status ?? (err.name === "ZodError" ? 400 : err.code === "P2002" ? 409 : err.code === "P2025" ? 404 : 500);
  res.status(status).json({ error: status === 500 ? "Внутрішня помилка сервера." : err.message });
}

