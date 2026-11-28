import express from "express";
import productRouter from "./routes/product.route.js";
import authRouter from "./routes/user.route.js";
import adminRouter from "./routes/admin.route.js";
import cookieParser from "cookie-parser";
const app = express();

app.use(express.json());
app.use(cookieParser());
// app.use("/api/products", productRouter);
app.use("/api/auth", authRouter);
app.use("/admin", adminRouter);

export default app;