import { Module } from '@nestjs/common';
import { CatalogModule } from '../catalog/catalog.module';
import { CrmModule } from '../crm/crm.module';
import { OrdersModule } from '../orders/orders.module';
import { ProspectsController } from './prospects.controller';
import { ProspectsService } from './prospects.service';
import { QuotesService } from './quotes.service';
import { SalesController } from './sales.controller';
import { SalesAiTools } from './sales.tools';

@Module({
  imports: [CatalogModule, CrmModule, OrdersModule],
  controllers: [SalesController, ProspectsController],
  providers: [QuotesService, ProspectsService, SalesAiTools],
  exports: [QuotesService, ProspectsService],
})
export class SalesModule {}
