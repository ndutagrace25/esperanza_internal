-- AlterEnum
ALTER TYPE "ChequeLeafStatus" ADD VALUE 'UNUSED';

-- AlterTable: an unused leaf has no payee yet
ALTER TABLE "cheque_leaves" ALTER COLUMN "payee" DROP NOT NULL;
