import express from "express";
import {
    renderPostgresPage,
    renderRedisPage,
    renderWorkersPage
} from "../controllers/admin/dashboard.controller.js";

const adminRouter = express.Router();

adminRouter.get("/", (req, res) => {
    return res.redirect("/admin/redis");
});

adminRouter.get("/redis", renderRedisPage);
adminRouter.get("/workers", renderWorkersPage);
adminRouter.get("/postgres", renderPostgresPage);

export default adminRouter;
