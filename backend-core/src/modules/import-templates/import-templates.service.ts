import { Injectable } from '@nestjs/common';
import { toNameKey } from '../../common/name-key.js';
import { CreateImportTemplateDto } from './dto/create-import-template.dto.js';
import { MATCH_WINDOW_DEFAULT_DAYS } from './dto/import-template-fields.js';
import { UpdateImportTemplateDto } from './dto/update-import-template.dto.js';
import { ImportTemplateResponse } from './dto/import-template-response.dto.js';
import {
  layoutOf,
  toImportTemplateResponse,
} from './import-template.mapper.js';
import {
  MappedCategoryMissingError,
  templateBusy,
  TemplateBusyError,
  templateInconsistent,
  TemplateMissingError,
  templateNameTaken,
  TemplateNameTakenError,
  templateNotFound,
  unknownMappedCategory,
} from './import-templates.errors.js';
import { ImportTemplatesRepository } from './import-templates.repository.js';
import { layoutProblems } from './template-layout.js';

/**
 * The rules of the import templates (import.md § Import templates): names
 * unique per user, parts that work together, mappings on categories of the
 * user. Errors leave as HTTP exceptions with a stable code.
 */
@Injectable()
export class ImportTemplatesService {
  constructor(private readonly templates: ImportTemplatesRepository) {}

  /** Every template of the user, by name ignoring case. */
  async list(): Promise<ImportTemplateResponse[]> {
    return (await this.templates.findAll()).map(toImportTemplateResponse);
  }

  async create({
    categoryMappings = [],
    ...dto
  }: CreateImportTemplateDto): Promise<ImportTemplateResponse> {
    try {
      const template = await this.templates.create(
        {
          name: dto.name,
          nameKey: toNameKey(dto.name),
          columns: dto.columns,
          header: dto.header ?? [],
          startRow: dto.startRow ?? null,
          delimiter: dto.delimiter ?? null,
          dateFormat: dto.dateFormat,
          decimalSeparator: dto.decimalSeparator,
          signConvention: dto.signConvention,
          bookedValue: dto.bookedValue ?? null,
          matchWindowDays: dto.matchWindowDays ?? MATCH_WINDOW_DEFAULT_DAYS,
          payeePrefixes: dto.payeePrefixes ?? [],
          genericTexts: dto.genericTexts ?? [],
        },
        categoryMappings,
      );
      return toImportTemplateResponse(template);
    } catch (error) {
      throw translate(error);
    }
  }

  /**
   * Changes what is sent. The parts that must agree are checked on the
   * template that the change would leave, under its lock: a new sign
   * convention alone is refused when the saved columns do not fit it.
   */
  async update(
    id: string,
    dto: UpdateImportTemplateDto,
  ): Promise<ImportTemplateResponse> {
    // An empty body changes nothing, not even updatedAt.
    if (Object.keys(dto).length === 0) {
      const template = await this.templates.find(id);
      if (!template) throw templateNotFound();
      return toImportTemplateResponse(template);
    }
    const { categoryMappings, ...change } = dto;
    try {
      const template = await this.templates.update(
        id,
        {
          ...change,
          nameKey: dto.name === undefined ? undefined : toNameKey(dto.name),
        },
        categoryMappings,
        (saved) => {
          const problems = layoutProblems({ ...layoutOf(saved), ...change });
          if (problems.length > 0) throw templateInconsistent(problems);
        },
      );
      return toImportTemplateResponse(template);
    } catch (error) {
      throw translate(error);
    }
  }

  /** Deletes a template; the accounts that used it as default have none (D-127). */
  async delete(id: string): Promise<void> {
    try {
      await this.templates.delete(id);
    } catch (error) {
      throw translate(error);
    }
  }
}

/** The HTTP answer to a domain error of the repository; anything else as it is. */
function translate(error: unknown): unknown {
  if (error instanceof TemplateNameTakenError) return templateNameTaken();
  if (error instanceof TemplateMissingError) return templateNotFound();
  if (error instanceof TemplateBusyError) return templateBusy();
  if (error instanceof MappedCategoryMissingError) {
    return unknownMappedCategory(error.index);
  }
  return error;
}
