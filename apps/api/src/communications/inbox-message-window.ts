import {Prisma} from '@prisma/client';
import {orderArchiveMinuteTies} from './inbox-archive-order';

/** Select before limiting: sending an old draft must not hide the newest reply. */
export async function latestInboxMessageIds(db:Pick<Prisma.TransactionClient,'$queryRaw'>,scope:{clientId?:string;conversationId?:string}){
  if(!scope.clientId&&!scope.conversationId)throw new Error('Inbox message scope is required');
  const condition=scope.conversationId?Prisma.sql`c."id"=${scope.conversationId}`:Prisma.sql`c."clientId"=${scope.clientId}`;
  const rows=await db.$queryRaw<{id:string;conversationId:string;effectiveAt:Date;metadata:unknown}[]>(Prisma.sql`
    WITH visible AS (
    SELECT m."id",m."conversationId",m."metadata",
      CASE WHEN m."direction"='OUTBOUND' AND m."status"='SENT' THEN COALESCE(m."sentAt",m."createdAt")
      WHEN m."direction"='INBOUND' THEN COALESCE(m."receivedAt",m."createdAt") ELSE m."createdAt" END AS "effectiveAt"
    FROM "Message" m INNER JOIN "Conversation" c ON c."id"=m."conversationId"
    WHERE ${condition} AND c."archivedAt" IS NULL
      AND m."messageType"<>'reaction'
      AND m."metadata" #>> '{deletion,deletedAt}' IS NULL
      AND m."metadata" ->> 'deduplicatedIntoMessageId' IS NULL
    ), ranked AS (SELECT *,RANK() OVER(ORDER BY "effectiveAt" DESC) AS position,
      ROW_NUMBER() OVER(ORDER BY "effectiveAt" DESC,"id" DESC) AS original_position,
      BOOL_OR("metadata" #>> '{historyArchive,policy}'='KEYCRM_SOURCE_ARCHIVE_V1') OVER(PARTITION BY "effectiveAt") AS has_archive
      FROM visible)
    SELECT "id","conversationId","effectiveAt","metadata" FROM ranked WHERE original_position<=300 OR (position<=300 AND has_archive)
    ORDER BY "effectiveAt" DESC,"id" DESC LIMIT 10001
  `);
  // Fetch the complete boundary minute before selecting 300. Never silently
  // truncate an oversized tie and pretend the source order was verified.
  if(rows.length>10000)throw Error('Слишком много сообщений с одинаковым временем: требуется проверка архива');
  return orderArchiveMinuteTies(rows).slice(0,300).map(({id})=>({id}));
}

export async function lastInstagramDirectMessageAt(
  db: Pick<Prisma.TransactionClient, '$queryRaw'>,
  conversationId: string,
  clientId: string,
  externalId: string | null,
): Promise<Date | null> {
  const scope = /^(\d+):(\d+)$/.exec(externalId ?? '');
  if (!scope) return null;

  // Old signed webhook fragments only stored the verified connected receiver.
  // New events also record the explicit recipient, including when it is missing.
  const [, receiverId, senderId] = scope;
  const [result] = await db.$queryRaw<{ lastInboundAt: string | null }[]>(Prisma.sql`
    SELECT MAX(("rawPayload" ->> 'originalTimestamp') COLLATE "C") AS "lastInboundAt"
    FROM "Message"
    WHERE "conversationId" = ${conversationId}
      AND EXISTS (
        SELECT 1 FROM "Conversation" AS channel
        WHERE channel."id" = "Message"."conversationId"
          AND channel."clientId" = ${clientId}
          AND channel."externalId" = ${externalId}
          AND channel."channel" = 'INSTAGRAM' AND channel."archivedAt" IS NULL
      )
      AND "direction" = 'INBOUND' AND "status" = 'RECEIVED'
      AND "messageType" NOT IN ('reaction', 'social_reaction', 'social_comment', 'social_mention', 'story_mention')
      AND "metadata" #>> '{engagement,kind}' IS DISTINCT FROM 'mention'
      AND NOT COALESCE(("metadata" -> 'attachmentTypes') ? 'story_mention', FALSE)
      AND "metadata" #>> '{deletion,deletedAt}' IS NULL
      AND "metadata" ->> 'deduplicatedIntoMessageId' IS NULL
      AND "rawPayload" ->> 'provider' = 'META'
      AND "rawPayload" ->> 'originalTimestamp' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$'
      AND (
        NOT ("rawPayload" ? 'directReplyRecipientId')
        OR "rawPayload" ->> 'directReplyRecipientId' = "rawPayload" ->> 'receiverId'
      )
      AND "rawPayload" ->> 'receiverId' = ${receiverId}
      AND "rawPayload" ->> 'externalSenderId' = ${senderId}
  `);
  const timestamp = Date.parse(result?.lastInboundAt ?? "");
  return Number.isFinite(timestamp) ? new Date(timestamp) : null;
}
