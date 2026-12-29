import { DateTime } from 'luxon';

import { AppError } from './AppError';
import { SCHOOL_TIMEZONE } from './schoolTimezone';

export interface CourseDates {
  fecha_inicio_curso?: string | null;
  fecha_fin_curso?: string | null;
}

/**
 * La fecha civil de la franja en Ecuador debe caer dentro del curso de su
 * cohorte, con ambos extremos incluidos. Un extremo sin fecha no restringe.
 */
export function assertInsideCourseWindow(scheduledAt: string, course: CourseDates): void {
  const day = DateTime.fromISO(scheduledAt).setZone(SCHOOL_TIMEZONE).toFormat('yyyy-MM-dd');
  const { fecha_inicio_curso: inicio, fecha_fin_curso: fin } = course;
  let message: string | null = null;
  if (inicio && day < inicio) {
    message = `La franja no puede ser anterior al inicio del curso (${inicio}).`;
  } else if (fin && day > fin) {
    message = `La franja no puede ser posterior al fin del curso (${fin}).`;
  }
  if (message) {
    throw new AppError(message, 400, { code: 'INVALID_FIELD', field: 'scheduledAt' });
  }
}
