import { PdfService } from "../pdf/pdf.service";
import { PushService } from "./push.service";
import { formatIsoDate, getApiTodayDateParts } from "../../shared/utils/api-date.util";

export type BookletNotificationResult = {
  checked: boolean;
  notificationsSent: number;
  pdfUrl: string | null;
  sundayIsoDate: string | null;
};

/**
 * Executado uma vez por dia. Enquanto o folheto do próximo domingo estiver
 * disponível, envia uma notificação por dia a cada inscrito que ainda não
 * baixou o folheto. Pode ser chamado mais de uma vez no mesmo dia sem
 * duplicar notificações (cada inscrição guarda a data do último envio).
 */
export async function runSundayBookletDailyNotifications(): Promise<BookletNotificationResult> {
  const sundayMissallete = await new PdfService().getNextSunday();

  if (!sundayMissallete?.content) {
    return { checked: true, notificationsSent: 0, pdfUrl: null, sundayIsoDate: null };
  }

  const pdfUrl = sundayMissallete.content;
  const sundayIsoDate = sundayMissallete.date;
  const todayIso = formatIsoDate(getApiTodayDateParts());

  const notificationsSent = await new PushService().sendDailyBookletNotifications(
    pdfUrl,
    sundayIsoDate,
    todayIso
  );

  return { checked: true, notificationsSent, pdfUrl, sundayIsoDate };
}
