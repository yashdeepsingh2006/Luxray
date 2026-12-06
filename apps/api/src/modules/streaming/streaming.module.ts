import { Module } from '@nestjs/common';
import { StreamBridge } from './stream-bridge.service';
import { STREAM_TRANSPORT } from './stream-transport';

/**
 * Event-broker transport for the control plane.
 *
 * Exported rather than global: the only module that talks to agents is the
 * tasks module, and a global provider invites unrelated code to publish frames
 * without passing the service that owns the leases.
 */
@Module({
  providers: [
    StreamBridge,
    { provide: STREAM_TRANSPORT, useExisting: StreamBridge },
  ],
  exports: [STREAM_TRANSPORT, StreamBridge],
})
export class StreamingModule {}
