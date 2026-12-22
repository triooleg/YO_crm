import { Body,Controller,Delete,Get,Header,Param,Patch,Post,Query,Req,Res,UseGuards } from "@nestjs/common";
import type { Request,Response } from "express";import type { User } from "@prisma/client";
import { Roles } from "../auth/roles.decorator";import { RolesGuard } from "../auth/roles.guard";import { SessionGuard } from "../auth/session.guard";
import { CreateExpenseCategoryDto,CreateExpenseDto,UpdateExpenseCategoryDto,UpdateExpenseDto,CreateInvoiceDto,UpdateInvoiceDto,UpdateProductionSettingsDto,UpdateSettingDto,UpdateExchangeRateProviderDto,CreateDocumentTemplateDto,UpdateDocumentTemplateDto,CreateOrderDocumentDto,PreviewOrderDocumentDto,InvoicePreviewDto,InvoiceFromTemplateDto,TemplateRevisionDto,ValidateDocumentTemplateDto,PreviewDocumentTemplateDto } from "./finance.dto";import { FinanceService } from "./finance.service";
import { ExchangeRatesService } from "./exchange-rates";
import { FinanceReportService } from "./finance-report.service";
import { FinanceReportQueryDto } from "./finance-report.dto";
import { OrderDocumentsService } from "./order-documents.service";
@Controller("finance") @UseGuards(SessionGuard,RolesGuard) export class FinanceController{
 constructor(private readonly finance:FinanceService,private readonly exchangeRates:ExchangeRatesService,private readonly reports:FinanceReportService,private readonly documents:OrderDocumentsService){}
 @Get("report") @Header("Cache-Control","no-store") @Roles("OWNER","ADMIN","ACCOUNTANT") report(@Query() query:FinanceReportQueryDto){return this.reports.report(query)}
 @Get("report/export") @Roles("OWNER","ADMIN","ACCOUNTANT") async exportReport(@Query() query:FinanceReportQueryDto,@Res() res:Response){const csv=await this.reports.report(query,true);res.setHeader("Content-Type","text/csv; charset=utf-8");res.setHeader("Content-Disposition",'attachment; filename="finance-report.csv"');res.setHeader("Cache-Control","no-store");return res.send(csv)}
 @Get("report/options") @Header("Cache-Control","no-store") @Roles("OWNER","ADMIN","ACCOUNTANT") reportOptions(@Query() query:FinanceReportQueryDto){return this.reports.options(query.search)}
 @Get("report/cache/diagnostics") @Header("Cache-Control","no-store") @Roles("OWNER","ADMIN") cacheDiagnostics(){return this.reports.cacheDiagnostics()}
 @Post("report/cache/rebuild") @Header("Cache-Control","no-store") @Roles("OWNER","ADMIN") rebuildCache(@Body() query:FinanceReportQueryDto,@Req() req:Request&{user:User}){return this.reports.rebuildCache(query.month,req.user)}
 @Get("report/orders/:id") @Header("Cache-Control","no-store") @Roles("OWNER","ADMIN","ACCOUNTANT") reportOrder(@Param("id") id:string,@Query() query:FinanceReportQueryDto){return this.reports.order(id,query)}
 @Get() @Roles("OWNER","ADMIN","ACCOUNTANT") summary(@Query("month") month?:string){return this.finance.summary(month)}
 @Get("settings") @Roles("OWNER","ADMIN") settings(){return this.finance.settings()}
 @Patch("settings") @Roles("OWNER","ADMIN") saveSetting(@Body() dto:UpdateSettingDto,@Req() req:Request&{user:User}){return this.finance.saveSetting(dto,req.user)}
 @Patch("settings/production") @Roles("OWNER","ADMIN") saveProductionSettings(@Body() dto:UpdateProductionSettingsDto,@Req() req:Request&{user:User}){return this.finance.saveProductionSettings(dto,req.user)}
 @Get("exchange-rates") @Roles("OWNER","ADMIN","MANAGER") exchangeRateStatus(){return this.exchangeRates.status()}
 @Patch("exchange-rates/settings") @Roles("OWNER","ADMIN") saveExchangeRateProvider(@Body() dto:UpdateExchangeRateProviderDto,@Req() req:Request&{user:User}){return this.exchangeRates.setProvider(dto.provider,req.user)}
 @Post("exchange-rates/refresh") @Roles("OWNER","ADMIN") refreshExchangeRates(@Req() req:Request&{user:User}){return this.exchangeRates.refresh(req.user)}
 @Post("exchange-rates/ensure-current") @Header("Cache-Control","no-store") @Roles("OWNER","ADMIN","ACCOUNTANT") ensureCurrentExchangeRates(@Req() req:Request&{user:User}){return this.exchangeRates.ensureCurrent(req.user)}
 @Post("expense-categories") @Roles("OWNER","ADMIN","ACCOUNTANT") category(@Body() dto:CreateExpenseCategoryDto,@Req() req:Request&{user:User}){return this.finance.createCategory(dto,req.user)}
 @Post("expenses") @Roles("OWNER","ADMIN","ACCOUNTANT") expense(@Body() dto:CreateExpenseDto,@Req() req:Request&{user:User}){return this.finance.createExpense(dto,req.user)}
 @Patch("expense-categories/:id") @Roles("OWNER","ADMIN","ACCOUNTANT") updateCategory(@Param("id") id:string,@Body() dto:UpdateExpenseCategoryDto,@Req() req:Request&{user:User}){return this.finance.updateCategory(id,dto,req.user)}
 @Patch("expenses/:id") @Roles("OWNER","ADMIN","ACCOUNTANT") updateExpense(@Param("id") id:string,@Body() dto:UpdateExpenseDto,@Req() req:Request&{user:User}){return this.finance.updateExpense(id,dto,req.user)}
 @Delete("expenses/:id") @Roles("OWNER","ADMIN","ACCOUNTANT") archiveExpense(@Param("id") id:string,@Req() req:Request&{user:User}){return this.finance.archiveExpense(id,req.user)}
 @Post("invoice-previews") @Header("Cache-Control","no-store") @Roles("OWNER","ADMIN","MANAGER","ACCOUNTANT") invoicePreview(@Body() dto:InvoicePreviewDto,@Req() req:Request&{user:User}){return this.documents.invoicePreview(dto,req.user)}
 @Get("invoice-previews/:token/document") @Roles("OWNER","ADMIN","MANAGER","ACCOUNTANT") async invoicePreviewDocument(@Param("token") token:string,@Query("download") download:string|undefined,@Req() req:Request&{user:User},@Res() res:Response){const document=await this.documents.invoicePreviewDocument(token,req.user);res.setHeader("Content-Type","application/pdf");res.setHeader("Content-Disposition",`${download==="1"?"attachment":"inline"}; filename="invoice-preview.pdf"`);res.setHeader("Cache-Control","no-store");res.setHeader("Content-Length",String(document.pdf.length));return res.send(document.pdf)}
 @Post("invoices/from-template") @Header("Cache-Control","no-store") @Roles("OWNER","ADMIN","MANAGER","ACCOUNTANT") invoiceFromTemplate(@Body() dto:InvoiceFromTemplateDto,@Req() req:Request&{user:User}){return this.documents.invoiceFromTemplate(dto,req.user)}
 @Post("invoices/:id/archive") @Roles("OWNER","ADMIN","ACCOUNTANT") archiveInvoice(@Param("id") id:string,@Req() req:Request&{user:User}){return this.documents.archiveInvoice(id,req.user)}
 @Post("document-templates/validate") @Roles("OWNER","ADMIN") validateTemplate(@Body() dto:ValidateDocumentTemplateDto){return this.documents.validateTemplate(dto)}
 @Post("document-templates/preview-html") @Header("Cache-Control","no-store") @Roles("OWNER","ADMIN") previewTemplateHtml(@Body() dto:PreviewDocumentTemplateDto,@Req() req:Request&{user:User}){return this.documents.previewTemplateHtml(dto,req.user)}
 @Post("document-templates/preview") @Roles("OWNER","ADMIN") async previewTemplate(@Body() dto:PreviewDocumentTemplateDto,@Req() req:Request&{user:User},@Res() res:Response){const pdf=await this.documents.previewTemplate(dto,req.user);res.setHeader("Content-Type","application/pdf");res.setHeader("Content-Disposition",'inline; filename="template-preview.pdf"');res.setHeader("Cache-Control","no-store");res.setHeader("Content-Length",String(pdf.length));return res.send(pdf)}
 @Post("document-templates/:id/default") @Roles("OWNER","ADMIN") defaultTemplate(@Param("id") id:string,@Body() dto:TemplateRevisionDto,@Req() req:Request&{user:User}){return this.documents.templateAction(id,dto,req.user)}
 @Post("document-templates/:id/archive") @Roles("OWNER","ADMIN") archiveTemplate(@Param("id") id:string,@Body() dto:TemplateRevisionDto,@Req() req:Request&{user:User}){return this.documents.templateAction(id,dto,req.user,true)}
 @Post("invoices") @Roles("OWNER","ADMIN","MANAGER","ACCOUNTANT") invoice(@Body() dto:CreateInvoiceDto,@Req() req:Request&{user:User}){return this.finance.createInvoice(dto,req.user)}
 @Patch("invoices/:id") @Roles("OWNER","ADMIN","ACCOUNTANT") updateInvoice(@Param("id") id:string,@Body() dto:UpdateInvoiceDto,@Req() req:Request&{user:User}){return this.finance.updateInvoice(id,dto,req.user)}
 @Get("clients/:clientId/invoices")
 @Header("Cache-Control", "private, no-store")
 @Roles("OWNER", "ADMIN", "MANAGER")
 clientInvoices(@Param("clientId") clientId: string) {
  return this.finance.clientInvoices(clientId);
 }

 @Get("clients/:clientId/invoices/:invoiceId/document")
 @Roles("OWNER", "ADMIN", "MANAGER")
 async clientInvoiceDocument(
  @Param("clientId") clientId: string,
  @Param("invoiceId") invoiceId: string,
  @Res() res: Response,
 ) {
  const document = await this.finance.document(invoiceId, clientId);
  const filename = "invoice-" + document.number.replace(/[^A-Za-z0-9_-]/g, "-") + ".pdf";
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  res.setHeader("Content-Length", String(document.pdf.length));
  return res.send(document.pdf);
 }

 @Get("invoices/:id/preview") @Header("Cache-Control","no-store") @Roles("OWNER","ADMIN","MANAGER","ACCOUNTANT") invoiceHtml(@Param("id") id:string){return this.documents.invoiceHtml(id)}
 @Get("invoices/:id/document") @Roles("OWNER","ADMIN","MANAGER","ACCOUNTANT") async document(@Param("id") id:string,@Query("download") download:string|undefined,@Query("print") _print:string|undefined,@Res() res:Response){const document=await this.finance.document(id),filename="invoice-"+document.number.replace(/[^A-Za-z0-9_-]/g,"-")+".pdf",disposition=download==="1"?"attachment":"inline";res.setHeader("Cache-Control","no-store");res.setHeader("Content-Type","application/pdf");res.setHeader("Content-Disposition",`${disposition}; filename="${filename}"`);res.setHeader("Content-Length",String(document.pdf.length));return res.send(document.pdf)}
 @Get("document-templates") @Roles("OWNER","ADMIN","MANAGER","ACCOUNTANT") documentTemplates(){return this.documents.templates()}
 @Get("document-field-definitions") @Roles("OWNER","ADMIN") documentFieldDefinitions(){return this.documents.fieldDefinitions()}
 @Post("document-templates") @Roles("OWNER","ADMIN") createDocumentTemplate(@Body() dto:CreateDocumentTemplateDto,@Req() req:Request&{user:User}){return this.documents.createTemplate(dto,req.user)}
 @Patch("document-templates/:id") @Roles("OWNER","ADMIN") updateDocumentTemplate(@Param("id") id:string,@Body() dto:UpdateDocumentTemplateDto,@Req() req:Request&{user:User}){return this.documents.updateTemplate(id,dto,req.user)}
 @Get("document-fields/:orderId") @Roles("OWNER","ADMIN","MANAGER","ACCOUNTANT") documentFields(@Param("orderId") orderId:string){return this.documents.fields(orderId)}
 @Post("documents/preview") @Roles("OWNER","ADMIN","MANAGER","ACCOUNTANT") async previewDocument(@Body() dto:PreviewOrderDocumentDto,@Res() res:Response){const pdf=await this.documents.preview(dto);res.setHeader("Content-Type","application/pdf");res.setHeader("Content-Disposition",'inline; filename="document-preview.pdf"');res.setHeader("Content-Length",String(pdf.length));return res.send(pdf)}
 @Post("documents") @Roles("OWNER","ADMIN","MANAGER","ACCOUNTANT") createDocument(@Body() dto:CreateOrderDocumentDto,@Req() req:Request&{user:User}){return this.documents.create(dto,req.user)}
 @Get("documents/:id/document") @Roles("OWNER","ADMIN","MANAGER","ACCOUNTANT") async orderDocument(@Param("id") id:string,@Query("download") download:string|undefined,@Res() res:Response){const document=await this.documents.document(id),filename="order-document-"+document.title.replace(/[^A-Za-z0-9_-]/g,"-")+".pdf";res.setHeader("Content-Type","application/pdf");res.setHeader("Content-Disposition",`${download==="1"?"attachment":"inline"}; filename="${filename}"`);res.setHeader("Content-Length",String(document.pdf.length));return res.send(document.pdf)}
}
