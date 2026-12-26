import { NextFunction, Request, Response } from "express";
import { PushSubscription } from "web-push";
import { PushService } from "./push.service";
import { runSundayBookletDailyNotifications } from "./push-cron.service";

export class PushController {
  public static async subscribe(req: Request, res: Response, next: NextFunction): Promise<void> {
    const subscription = req.body as PushSubscription;

    if (
      !subscription?.endpoint ||
      typeof subscription.endpoint !== "string" ||
      !subscription?.keys?.auth ||
      !subscription?.keys?.p256dh
    ) {
      res.status(400).json({ error: "Objeto de inscrição inválido." });
      return;
    }

    await new PushService().saveSubscription(subscription);
    res.status(201).json({ message: "Inscrito com sucesso." });
  }

  public static async unsubscribe(req: Request, res: Response, next: NextFunction): Promise<void> {
    const { endpoint } = req.body as { endpoint?: unknown };

    if (!endpoint || typeof endpoint !== "string") {
      res.status(400).json({ error: "O campo endpoint é obrigatório." });
      return;
    }

    await new PushService().removeSubscription(endpoint);
    res.status(200).json({ message: "Inscrição cancelada com sucesso." });
  }

  /**
   * Rota antiga: versões anteriores do app chamavam ao simplesmente abrir a
   * tela, o que não significa que o folheto foi baixado. Mantida só para
   * compatibilidade e não registra nada.
   */
  public static async markSeen(req: Request, res: Response, next: NextFunction): Promise<void> {
    res.status(200).json({ message: "Ignorado: use /push/mark-downloaded." });
  }

  public static async markDownloaded(req: Request, res: Response, next: NextFunction): Promise<void> {
    const { endpoint, sundayIsoDate } = req.body as { endpoint?: unknown; sundayIsoDate?: unknown };

    if (!endpoint || typeof endpoint !== "string") {
      res.status(400).json({ error: "O campo endpoint é obrigatório." });
      return;
    }

    if (!sundayIsoDate || typeof sundayIsoDate !== "string") {
      res.status(400).json({ error: "O campo sundayIsoDate é obrigatório." });
      return;
    }

    if (!/^\d{4}-\d{2}-\d{2}$/.test(sundayIsoDate)) {
      res.status(400).json({ error: "O campo sundayIsoDate deve estar no formato AAAA-MM-DD." });
      return;
    }

    await new PushService().markBookletDownloaded(endpoint, sundayIsoDate);
    res.status(200).json({ message: "Download registrado." });
  }

  public static async cronBookletDaily(req: Request, res: Response, next: NextFunction): Promise<void> {
    const result = await runSundayBookletDailyNotifications();
    res.status(200).json(result);
  }
}
