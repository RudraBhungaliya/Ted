-- AlterTable
ALTER TABLE "SessionAnalytics" ADD COLUMN     "longestAnswerSeconds" INTEGER,
ADD COLUMN     "speakingSeconds" INTEGER,
ADD COLUMN     "wordsPerMinute" INTEGER;
