export const PLUGIN_ID = 'signalk-unifi-protect'

/**
 * Where the camera page is served. Not under /plugins/<id>, which is for
 * admins only: every user of the chartplotter loads it.
 */
export const ASSET_BASE = `/plotterext/${PLUGIN_ID}`

/** The Plotter Extensions manifest (apiVersion 1). */
export function buildManifest(version: string) {
  return {
    name: 'UniFi Protect',
    description:
      'The UniFi Protect cameras live, in a window over the chart or beside it in a split screen, with a bar to choose the camera and the option to follow the camera that sees motion.',
    version,
    apiVersion: '1',
    requires: ['panels.iframe'],
    optional: ['buttons', 'windows', 'panes'],
    panels: [
      {
        id: 'cameras',
        title: 'Cameras',
        type: 'iframe',
        url: `${ASSET_BASE}/cameras.html`,
        lifecycle: 'onOpen',
        pane: true
      }
    ],
    buttons: [
      {
        id: 'cameras',
        title: 'Cameras',
        icon: 'videocam',
        action: {
          type: 'toggleWindow',
          panel: 'cameras',
          geometry: { anchor: 'top-right', offset: { x: 16, y: 16 }, width: 480, height: 320 },
          restoreKey: 'cameras',
          single: true
        }
      }
    ]
  }
}
