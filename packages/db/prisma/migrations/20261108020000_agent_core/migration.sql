-- CreateTable
CREATE TABLE "ConversationPlan" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "items" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ConversationPlan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ConversationSummary" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "prefixHash" TEXT NOT NULL,
    "coveredCount" INTEGER NOT NULL,
    "lastMessageId" TEXT,
    "summary" TEXT NOT NULL,
    "modelId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ConversationSummary_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ConversationPlan_conversationId_key" ON "ConversationPlan"("conversationId");

-- CreateIndex
CREATE INDEX "ConversationPlan_userId_idx" ON "ConversationPlan"("userId");

-- CreateIndex
CREATE INDEX "ConversationSummary_userId_conversationId_idx" ON "ConversationSummary"("userId", "conversationId");

-- CreateIndex
CREATE UNIQUE INDEX "ConversationSummary_conversationId_prefixHash_key" ON "ConversationSummary"("conversationId", "prefixHash");

-- AddForeignKey
ALTER TABLE "ConversationPlan" ADD CONSTRAINT "ConversationPlan_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConversationPlan" ADD CONSTRAINT "ConversationPlan_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "Conversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConversationSummary" ADD CONSTRAINT "ConversationSummary_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConversationSummary" ADD CONSTRAINT "ConversationSummary_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "Conversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

