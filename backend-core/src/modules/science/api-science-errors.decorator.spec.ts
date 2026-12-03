import 'reflect-metadata';
import { DECORATORS } from '@nestjs/swagger';
import { ApiScienceErrors } from './api-science-errors.decorator.js';

const documentedStatuses = (
  controller: { prototype: object },
  method: string,
): string[] => {
  const handler = Object.getOwnPropertyDescriptor(controller.prototype, method)
    ?.value as object;
  const responses = (Reflect.getMetadata(DECORATORS.API_RESPONSE, handler) ??
    {}) as Record<string, unknown>;
  return Object.keys(responses);
};

class ScienceBackedController {
  @ApiScienceErrors()
  compute(): void {}
}

describe('ApiScienceErrors (Swagger)', () => {
  it('documents the science failures 502, 503 and 504', () => {
    expect(documentedStatuses(ScienceBackedController, 'compute')).toEqual(
      expect.arrayContaining(['502', '503', '504']),
    );
  });
});
