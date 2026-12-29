import type { SupabaseClient } from '@supabase/supabase-js';

import type { Database } from '../../src/config/database.types';
import { PracticeSlotService } from '../../src/services/practiceSlot.service';
import { createChain } from '../helpers/supabaseMock';

const COURSE = { id: 'cohort', fecha_inicio_curso: '2026-03-02', fecha_fin_curso: '2026-03-31' };
const INSTRUCTOR = { id: 'instructor', rol: 'instructor', activo: true };

const serviceWith = (from: jest.Mock): PracticeSlotService =>
  new PracticeSlotService({ from } as unknown as SupabaseClient<Database>);

function createWith(scheduledAt: string, cohort: object = COURSE) {
  const write = createChain({ data: {}, error: null });
  const from = jest.fn()
    .mockReturnValueOnce(createChain({ data: cohort, error: null }))
    .mockReturnValueOnce(createChain({ data: INSTRUCTOR, error: null }))
    .mockReturnValueOnce(write);
  const result = serviceWith(from)
    .createSlot({ cohortId: 'cohort', instructorId: 'instructor', scheduledAt });
  return { result, write };
}

const outside = (message: string) => ({
  statusCode: 400, code: 'INVALID_FIELD', field: 'scheduledAt',
  message: expect.stringContaining(message),
});

describe('franjas dentro de las fechas del curso: crear', () => {
  it.each([
    ['dentro del curso', '2026-03-15T10:00:00-05:00'],
    ['el primer día a las 00:00', '2026-03-02T00:00:00-05:00'],
    ['el último día a las 23:30 (día siguiente en UTC)', '2026-03-31T23:30:00-05:00'],
    ['el mismo caso enviado en UTC', '2026-04-01T04:30:00Z'],
  ])('acepta %s', async (_caso, scheduledAt) => {
    const { result, write } = createWith(scheduledAt);
    await expect(result).resolves.toBeDefined();
    expect(write.insert).toHaveBeenCalled();
  });

  it.each([
    ['2026-03-01T23:30:00-05:00', 'anterior al inicio del curso (2026-03-02)'],
    ['2026-03-02T04:30:00Z', 'anterior al inicio del curso'],
    ['2026-04-01T00:00:00-05:00', 'posterior al fin del curso (2026-03-31)'],
  ])('rechaza %s sin escribir', async (scheduledAt, message) => {
    const { result, write } = createWith(scheduledAt);
    await expect(result).rejects.toMatchObject(outside(message));
    expect(write.insert).not.toHaveBeenCalled();
  });

  it.each([
    [{ id: 'cohort', fecha_inicio_curso: null, fecha_fin_curso: '2026-03-31' }, '2020-01-01T10:00:00Z'],
    [{ id: 'cohort', fecha_inicio_curso: '2026-03-02', fecha_fin_curso: null }, '2030-01-01T10:00:00Z'],
  ])('un extremo sin fecha no restringe (%p)', async (cohort, scheduledAt) => {
    await expect(createWith(scheduledAt, cohort).result).resolves.toBeDefined();
  });
});

describe('franjas dentro de las fechas del curso: editar', () => {
  const current = {
    instructor_id: 'instructor', cohort_id: 'cohort', status: 'disponible',
    scheduled_at: '2026-04-10T15:00:00+00:00',
  };

  function updateWith(row: object, ...rest: object[]) {
    const write = createChain({ data: {}, error: null });
    const from = jest.fn().mockReturnValueOnce(createChain({ data: row, error: null }));
    rest.forEach((data) => from.mockReturnValueOnce(createChain({ data, error: null })));
    from.mockReturnValueOnce(write);
    return { service: serviceWith(from), write, from };
  }

  it('mueve la franja a un día del curso', async () => {
    const { service, write } = updateWith(current, COURSE);
    await service.updateSlot('slot', { scheduledAt: '2026-03-31T23:30:00-05:00' });
    expect(write.update).toHaveBeenCalledWith({ scheduled_at: '2026-04-01T04:30:00.000Z' });
  });

  it('rechaza moverla fuera del curso sin escribir', async () => {
    const { service, write } = updateWith(current, COURSE);
    await expect(service.updateSlot('slot', { scheduledAt: '2026-04-11T10:00:00-05:00' }))
      .rejects.toMatchObject(outside('posterior al fin del curso'));
    expect(write.update).not.toHaveBeenCalled();
  });

  it('no valida si el horario reenviado es el mismo, aunque esté fuera del curso', async () => {
    const { service, from } = updateWith(current);
    await service.updateSlot('slot', {
      instructorId: 'instructor', scheduledAt: '2026-04-10T10:00:00-05:00',
    });
    expect(from).toHaveBeenCalledTimes(2);
    expect(from).not.toHaveBeenCalledWith('cohorts');
  });

  it('una franja sin cohorte se puede mover', async () => {
    const { service, from } = updateWith({ ...current, cohort_id: null });
    await service.updateSlot('slot', { scheduledAt: '2030-01-01T10:00:00Z' });
    expect(from).not.toHaveBeenCalledWith('cohorts');
  });
});
