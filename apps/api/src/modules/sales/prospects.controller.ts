import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import {
  PERMISSIONS,
  createProspectSchema,
  prospectContactSchema,
  prospectListQuerySchema,
  updateProspectSchema,
  type CreateProspectInput,
  type ProspectListQuery,
  type UpdateProspectInput,
} from '@spiceos/contracts';
import { RequirePermissions } from '../../shared/auth/decorators';
import { ZodPipe } from '../../shared/http/zod-validation.pipe';
import { ProspectsService } from './prospects.service';

const contactBody = prospectContactSchema.extend({ type: z.enum(['CALL', 'VISIT', 'WHATSAPP', 'SAMPLE_SENT', 'NOTE']).default('CALL') });

@ApiTags('Ventas')
@ApiBearerAuth()
@Controller('sales/prospects')
export class ProspectsController {
  constructor(private readonly prospects: ProspectsService) {}

  @Get()
  @RequirePermissions(PERMISSIONS.sales.opportunityRead)
  list(@Query(new ZodPipe(prospectListQuerySchema)) query: ProspectListQuery) {
    return this.prospects.list(query);
  }

  @Post()
  @RequirePermissions(PERMISSIONS.sales.opportunityWrite)
  create(@Body(new ZodPipe(createProspectSchema)) body: CreateProspectInput) {
    return this.prospects.create(body);
  }

  @Get(':id')
  @RequirePermissions(PERMISSIONS.sales.opportunityRead)
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.prospects.get(id);
  }

  @Patch(':id')
  @RequirePermissions(PERMISSIONS.sales.opportunityWrite)
  update(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(updateProspectSchema)) body: UpdateProspectInput) {
    return this.prospects.update(id, body);
  }

  @Post(':id/contacts')
  @RequirePermissions(PERMISSIONS.sales.opportunityWrite)
  contact(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(contactBody)) body: z.infer<typeof contactBody>) {
    return this.prospects.contact(id, body);
  }
}
