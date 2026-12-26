import express from "express";
import cors from "cors";
import cron from "node-cron";
import { routes } from "./routes/index"
import { pageNotFoundHandler } from "./middlewares/page-not-found.middleware";
import { errorHandler } from "./middlewares/error-handler.middleware";
import { initializeApp } from "firebase-admin/app";
import { runSundayBookletDailyNotifications } from "./modules/push/push-cron.service";

initializeApp();
const app = express();

app.use(cors());

routes(app);
pageNotFoundHandler(app);
errorHandler(app);

if (!process.env.VERCEL) {
  app.listen(3000);

  // Local dev: espelha o cron da Vercel (12:00 UTC = 09:00 em São Paulo)
  cron.schedule("0 9 * * *", async () => {
    try {
      await runSundayBookletDailyNotifications();
    } catch {
      // Silently ignore cron errors to avoid crashing the server
    }
  }, { timezone: "America/Sao_Paulo" });
}

export default app;
