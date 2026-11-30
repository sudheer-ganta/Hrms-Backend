import crypto from 'node:crypto';
import mongoose, { Schema } from 'mongoose';
import { requireDb } from '../../config/db.js';

const TICKET_TTL_MS = 30_000;

interface StreamTicket { ticketHash: string; userId: string; expiresAt: Date }
const TicketSchema = new Schema<StreamTicket>(
  {
    ticketHash: { type: String, required: true, unique: true },
    userId: { type: String, required: true },
    // MongoDB removes the document itself once this moment passes.
    expiresAt: { type: Date, required: true, index: { expireAfterSeconds: 0 } },
  },
  { collection: 'stream_tickets', versionKey: false }
);
const TicketModel = mongoose.models.StreamTicket ?? mongoose.model<StreamTicket>('StreamTicket', TicketSchema);

const hash = (ticket: string) => crypto.createHash('sha256').update(ticket).digest('hex');

/**
 * The live-update stream (EventSource) cannot send an Authorization header, so it used to carry the long-lived login
 * token in the web address, where logs and history keep it. Instead the signed-in app asks for a ticket: random, good for
 * 30 seconds and ONE use, valid only on the stream. A leaked address is worthless a moment later. Stored in MongoDB so any
 * server instance can redeem a ticket another one issued.
 */
class StreamTicketService {
  public async issue(userId: string): Promise<{ ticket: string; expiresInSeconds: number }> {
    requireDb();
    const ticket = crypto.randomBytes(32).toString('hex');
    await TicketModel.create({ ticketHash: hash(ticket), userId, expiresAt: new Date(Date.now() + TICKET_TTL_MS) });
    return { ticket, expiresInSeconds: TICKET_TTL_MS / 1000 };
  }

  /** Burns the ticket and returns who it was for, or null when it is unknown, used or expired. */
  public async redeem(ticket: string): Promise<string | null> {
    requireDb();
    if (!/^[0-9a-f]{64}$/.test(ticket)) return null;
    const doc: any = await TicketModel.findOneAndDelete({ ticketHash: hash(ticket) });
    if (!doc || new Date(doc.expiresAt).getTime() < Date.now()) return null;
    return String(doc.userId);
  }
}

export const streamTicketService = new StreamTicketService();
