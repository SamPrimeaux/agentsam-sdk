import { CreditCard, RotateCcw, ShieldAlert } from 'lucide-react';
import type { WorkflowNodeKind } from '@inneranimalmedia/agentsam-workbench/workflows';

/** Review checklists meant to be started by a verified Stripe event. They move no money. */
export const paymentWorkflowTemplates: { id:string; title:string; description:string; category:string; triggerEvent:string; icon:typeof CreditCard; steps:Array<[WorkflowNodeKind,string,string]> }[] = [
  { id:'payment-follow-up', title:'New payment follow-up', category:'Payments', triggerEvent:'stripe.checkout.session.completed', icon:CreditCard,
    description:'Check a completed checkout and approve the follow-up before anything is sent.', steps:[
    ['approval','Check the payment','Confirm the amount, currency and order in Stripe, and that it was not already handled.'],
    ['approval','Approve the follow-up','Confirm fulfillment details and the message. Nothing is sent by this workflow.'],
    ['output','Return the order handoff','List the payment reference, owner and next action.'],
  ]},
  { id:'failed-payment-recovery', title:'Failed payment recovery', category:'Payments', triggerEvent:'stripe.invoice.payment_failed', icon:RotateCcw,
    description:'Review a failed invoice payment and agree on the next contact.', steps:[
    ['approval','Review the failed invoice','Check the invoice and retry schedule in Stripe before contacting the customer.'],
    ['approval','Choose the next action','Decide whether to wait for the retry, contact the customer or pause service.'],
    ['output','Return the recovery plan','Record the decision, owner and follow-up date.'],
  ]},
  { id:'dispute-response', title:'Dispute response', category:'Payments', triggerEvent:'stripe.charge.dispute.created', icon:ShieldAlert,
    description:'Collect evidence and record a decision before a dispute deadline.', steps:[
    ['approval','Check the dispute','Confirm the reason, amount and evidence due date in Stripe.'],
    ['approval','Approve the evidence','Review order, delivery and contact records. Submit them in Stripe.'],
    ['output','Return the dispute record','Record what was submitted and who follows up.'],
  ]},
];
