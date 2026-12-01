import { requireStoredUser } from "../../../utils/session";
import { guardJsonRequest } from "../../../utils/request-guard";
import {
  deleteChallenge,
  findChallenge,
} from "../../../services/auth-challenge-store";

/** Отмена ожидающей привязки Telegram из кабинета. */
export default defineEventHandler(async (event) => {
  const body = (await guardJsonRequest(event, 1024)) as {
    pendingId?: unknown;
  };
  const user = await requireStoredUser(event);
  const pendingId = typeof body.pendingId === "string" ? body.pendingId : "";
  const challenge = await findChallenge(pendingId);
  if (challenge && challenge.kind === "link" && challenge.userId === user.id)
    await deleteChallenge(challenge.id);
  return { status: "cancelled" as const };
});
