import QtQuick 2.6
import Eos.Window 0.1

WebOSWindow {
    id: screen
    width: 1920
    height: 1080
    appId: "hu.winben.photos"
    windowType: "_WEBOS_WINDOW_TYPE_SCREENSAVER"
    visible: false
    color: "black"
    property int front: -1

    Repeater {
        id: layers
        model: 2
        Image {
            anchors.fill: parent
            sourceSize: Qt.size(1920, 1080)
            fillMode: Image.PreserveAspectFit
            autoTransform: true
            asynchronous: true
            cache: false
            opacity: screen.front === index ? 1 : 0
            Behavior on opacity { NumberAnimation { duration: 600 } }
            onStatusChanged: {
                if (status === Image.Ready) {
                    screen.front = index
                    screen.visible = true
                }
            }
        }
    }
    Timer {
        interval: 17000
        triggeredOnStart: true
        running: true
        repeat: true
        onTriggered: {
            var next = layers.itemAt(screen.front === 0 ? 1 : 0)
            if (next) {
                next.source = ""
                next.source = "file:///tmp/lg-photos/current"
            }
        }
    }
}
