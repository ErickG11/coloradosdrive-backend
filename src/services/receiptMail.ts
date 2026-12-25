import { mailer } from '../config/mailer';
import { supabaseAdmin } from '../config/supabase';
import { EmailService } from './email.service';
import { ReceiptService } from './receipt.service';
import { ReceiptMailService } from './receiptMail.service';
import { receiptPdf } from './receiptPdf.service';

export const receiptMail = new ReceiptMailService(
  supabaseAdmin,
  new EmailService(mailer),
  new ReceiptService(supabaseAdmin),
  receiptPdf,
);
