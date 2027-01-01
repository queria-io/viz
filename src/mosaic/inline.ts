import { Coordinator, type MosaicClient } from "@uwdata/mosaic-core";
import { ConnectedMark } from "@uwdata/mosaic-plot";

// Mosaic 0.35.1's ConnectedMark orders a SQL query even when inline data
// produced no query. Keep the native mark and its channels, but skip SQL
// on this instance only. A null query asks the coordinator to draw directly.
export class InlineCoordinator extends Coordinator {
  override connect(client: MosaicClient) {
    if (client instanceof ConnectedMark && client.hasOwnData()) {
      client.query = () => null;
    }
    super.connect(client);
  }
}
