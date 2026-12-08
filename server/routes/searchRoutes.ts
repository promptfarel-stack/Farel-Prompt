import { Router } from 'express';
import { and, asc, desc, eq, ilike, inArray, or } from 'drizzle-orm';
import { db, safeDbQuery } from '../../src/db/index.ts';
import {
  archiveCategories,
  archives,
  classes,
  incomingLetters,
  outgoingLetters,
  students,
} from '../../src/db/schema.ts';
import { requireAuth } from '../middleware/auth.ts';
import { resolveAllowedClassScope } from '../utils/domain.ts';

export const searchRouter = Router();

searchRouter.get('/', requireAuth, async (req, res) => {
  try {
    const q = String(req.query.q || '').trim();
    const limit = Math.min(30, Math.max(1, Number(req.query.limit || 8)));

    if (!q) {
      res.json({ archives: [], incoming_letters: [], outgoing_letters: [], students: [], total: 0 });
      return;
    }

    const pat = `%${q}%`;
    const user = req.authUser!;
    const hasPerm = (code: string) => user.roleCode === 'admin' || user.permissions.includes(code);
    const scope = resolveAllowedClassScope(user);

    const data = await safeDbQuery(async () => {
      const archiveResults = hasPerm('archives.view')
        ? await db
            .select({
              id: archives.id,
              title: archives.title,
              document_number: archives.documentNumber,
              document_date: archives.documentDate,
              file_name: archives.fileName,
              category_name: archiveCategories.name,
            })
            .from(archives)
            .leftJoin(archiveCategories, eq(archiveCategories.id, archives.categoryId))
            .where(
              or(
                ilike(archives.title, pat),
                ilike(archives.documentNumber, pat),
                ilike(archiveCategories.name, pat),
              ),
            )
            .orderBy(desc(archives.id))
            .limit(limit)
        : [];

      const incomingResults = hasPerm('incoming.view')
        ? await db
            .select({
              id: incomingLetters.id,
              agenda_number: incomingLetters.agendaNumber,
              letter_number: incomingLetters.letterNumber,
              subject: incomingLetters.subject,
              origin: incomingLetters.origin,
              received_date: incomingLetters.receivedDate,
              status: incomingLetters.status,
            })
            .from(incomingLetters)
            .where(
              or(
                ilike(incomingLetters.agendaNumber, pat),
                ilike(incomingLetters.letterNumber, pat),
                ilike(incomingLetters.subject, pat),
                ilike(incomingLetters.origin, pat),
              ),
            )
            .orderBy(desc(incomingLetters.id))
            .limit(limit)
        : [];

      const outgoingResults = hasPerm('outgoing.view')
        ? await db
            .select({
              id: outgoingLetters.id,
              letter_number: outgoingLetters.letterNumber,
              letter_type: outgoingLetters.letterType,
              subject: outgoingLetters.subject,
              recipient_name: outgoingLetters.recipientName,
              letter_date: outgoingLetters.letterDate,
              status: outgoingLetters.status,
            })
            .from(outgoingLetters)
            .where(
              or(
                ilike(outgoingLetters.letterNumber, pat),
                ilike(outgoingLetters.subject, pat),
                ilike(outgoingLetters.letterType, pat),
                ilike(outgoingLetters.recipientName, pat),
              ),
            )
            .orderBy(desc(outgoingLetters.id))
            .limit(limit)
        : [];

      const studentResults =
        hasPerm('students.view') && (!scope.restricted || scope.allowedClassIds.length > 0)
          ? await db
              .select({
                id: students.id,
                nis: students.nis,
                nisn: students.nisn,
                full_name: students.fullName,
                status: students.status,
                class_name: classes.name,
              })
              .from(students)
              .leftJoin(classes, eq(classes.id, students.classId))
              .where(
                and(
                  or(
                    ilike(students.fullName, pat),
                    ilike(students.nis, pat),
                    ilike(students.nisn, pat),
                  ),
                  scope.restricted ? inArray(students.classId, scope.allowedClassIds) : undefined,
                ),
              )
              .orderBy(asc(students.fullName))
              .limit(limit)
          : [];

      return {
        archives: archiveResults,
        incoming_letters: incomingResults,
        outgoing_letters: outgoingResults,
        students: studentResults,
        total: archiveResults.length + incomingResults.length + outgoingResults.length + studentResults.length,
      };
    }, 'Gagal menjalankan pencarian global.');

    res.json(data);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});
