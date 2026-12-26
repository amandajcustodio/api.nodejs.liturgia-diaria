import { Router } from "express";
import asyncHandler from "express-async-handler";
import { cronAuth } from "../middlewares/cron-auth.middleware";
import { PushController } from "../modules/push/push.controller";

export const pushRoute = Router();

pushRoute.post("/push/subscribe", asyncHandler(PushController.subscribe));
pushRoute.post("/push/unsubscribe", asyncHandler(PushController.unsubscribe));
pushRoute.post("/push/mark-seen", asyncHandler(PushController.markSeen));
pushRoute.post("/push/mark-downloaded", asyncHandler(PushController.markDownloaded));
pushRoute.get("/cron/push-booklet-daily", cronAuth, asyncHandler(PushController.cronBookletDaily));
// Rotas antigas, mantidas como apelido (o envio é idempotente no mesmo dia).
pushRoute.get("/cron/push-booklet-check", cronAuth, asyncHandler(PushController.cronBookletDaily));
pushRoute.get("/cron/push-booklet-reminder", cronAuth, asyncHandler(PushController.cronBookletDaily));
