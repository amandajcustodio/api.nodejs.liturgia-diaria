import { getFirestore } from "firebase-admin/firestore";
import webpush, { PushSubscription } from "web-push";

const SUBSCRIPTIONS_COLLECTION = "push_subscriptions";

type PushPayloadType = "available" | "reminder";

type PushPayload = {
  title: string;
  body: string;
  url: string;
  tag: string;
  sundayIsoDate: string;
};

type SubscriptionDoc = {
  subscription: PushSubscription;
  updatedAt?: string;
  /** Domingo cujo folheto o usuário já baixou (botão, link do PDF ou toque na notificação). */
  lastDownloadedSundayDate?: string | null;
  /** Domingo do último folheto notificado, para diferenciar "disponível" de "lembrete". */
  lastNotifiedSundayDate?: string | null;
  /** Último dia (AAAA-MM-DD) em que esta inscrição recebeu notificação. */
  lastReminderDate?: string | null;
};

function initVapid(): void {
  const publicKey = process.env.VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  const email = process.env.VAPID_EMAIL ?? "mailto:amandajcustodio@outlook.com";

  if (!publicKey || !privateKey) {
    return;
  }

  webpush.setVapidDetails(email, publicKey, privateKey);
}

initVapid();

function subscriptionDocId(endpoint: string): string {
  return Buffer.from(endpoint).toString("base64").replace(/[+/=]/g, "").slice(-80);
}

function buildPayload(type: PushPayloadType, pdfUrl: string, sundayIsoDate: string): PushPayload {
  if (type === "available") {
    return {
      title: "Folheto de Domingo disponível! 📖",
      body: "O folheto de domingo desta semana já está disponível. Toque para baixar.",
      url: pdfUrl,
      tag: "sunday-booklet",
      sundayIsoDate,
    };
  }

  return {
    title: "Lembrete: folheto de domingo 📖",
    body: "Você ainda não baixou o folheto de domingo. Toque para baixar.",
    url: pdfUrl,
    tag: "sunday-booklet",
    sundayIsoDate,
  };
}

export class PushService {
  private readonly db = getFirestore();

  async saveSubscription(subscription: PushSubscription): Promise<void> {
    const id = subscriptionDocId(subscription.endpoint);
    await this.db.collection(SUBSCRIPTIONS_COLLECTION).doc(id).set({
      subscription,
      updatedAt: new Date().toISOString(),
    }, { merge: true });
  }

  async removeSubscription(endpoint: string): Promise<void> {
    const id = subscriptionDocId(endpoint);
    await this.db.collection(SUBSCRIPTIONS_COLLECTION).doc(id).delete();
  }

  async markBookletDownloaded(endpoint: string, sundayIsoDate: string): Promise<void> {
    const id = subscriptionDocId(endpoint);
    await this.db.collection(SUBSCRIPTIONS_COLLECTION).doc(id).set({
      lastDownloadedSundayDate: sundayIsoDate,
      lastDownloadedAt: new Date().toISOString(),
    }, { merge: true });
  }

  private async sendToSubscription(
    doc: FirebaseFirestore.QueryDocumentSnapshot,
    payload: PushPayload,
    mergeFields: Record<string, string>
  ): Promise<boolean> {
    const { subscription } = doc.data() as SubscriptionDoc;

    try {
      await webpush.sendNotification(subscription, JSON.stringify(payload));
      await doc.ref.set(mergeFields, { merge: true });
      return true;
    } catch (error: unknown) {
      const status = (error as { statusCode?: number }).statusCode;
      if (status === 410 || status === 404) {
        await doc.ref.delete();
      }

      return false;
    }
  }

  /**
   * Envia no máximo uma notificação por dia a cada inscrição que ainda não
   * baixou o folheto do domingo informado.
   */
  async sendDailyBookletNotifications(
    pdfUrl: string,
    sundayIsoDate: string,
    todayIso: string
  ): Promise<number> {
    const snapshot = await this.db.collection(SUBSCRIPTIONS_COLLECTION).get();

    if (snapshot.empty) {
      return 0;
    }

    const sends = snapshot.docs.map(async (doc) => {
      const data = doc.data() as SubscriptionDoc;

      if (!data.subscription?.endpoint) {
        return false;
      }

      if (data.lastDownloadedSundayDate === sundayIsoDate || data.lastReminderDate === todayIso) {
        return false;
      }

      const type: PushPayloadType = data.lastNotifiedSundayDate === sundayIsoDate ? "reminder" : "available";

      return this.sendToSubscription(doc, buildPayload(type, pdfUrl, sundayIsoDate), {
        lastReminderDate: todayIso,
        lastNotifiedSundayDate: sundayIsoDate,
      });
    });

    const results = await Promise.allSettled(sends);
    return results.filter((result) => result.status === "fulfilled" && result.value).length;
  }
}
