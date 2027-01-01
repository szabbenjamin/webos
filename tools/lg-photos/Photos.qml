import QtQuick 2.6
import Eos.Window 0.1

WebOSWindow {
    id: viewer
    width: 1920
    height: 1080
    appId: "hu.winben.photos"
    windowType: "_WEBOS_WINDOW_TYPE_SCREENSAVER"
    visible: false
    color: "black"
    readonly property string marker: "file:///tmp/lg-photos/current"
    property int sequence: 0
    property int front: -1
    property bool reading: false

    function acknowledge(number) {
        var request = new XMLHttpRequest()
        request.open("PUT", marker + ".ack")
        request.send(String(number))
    }

    function preload() {
        if (reading) return
        reading = true
        var request = new XMLHttpRequest()
        request.onreadystatechange = function() {
            if (request.readyState !== XMLHttpRequest.DONE) return
            viewer.reading = false
            var number = Number(request.responseText)
            if (!(number > viewer.sequence)) return
            var next = layers.itemAt(viewer.front === 0 ? 1 : 0)
            if (!next) return
            viewer.sequence = number
            next.source = viewer.marker + "-" + number
        }
        request.open("GET", marker)
        request.send()
    }

    function advance() {
        var next = layers.itemAt(front === 0 ? 1 : 0)
        if (hold.running || !next || next.status !== Image.Ready) return
        front = front === 0 ? 1 : 0
        hold.start()
        next.reveal()
    }

    Repeater {
        id: layers
        model: 2
        Image {
            id: photo
            width: viewer.width
            height: viewer.height
            sourceSize: Qt.size(2048, 2048)
            fillMode: Image.PreserveAspectFit
            autoTransform: true
            asynchronous: true
            cache: false
            opacity: 0
            property real angle: 0
            property real progress: -1

            // Fit first so paintedWidth/Height reflect the decoded orientation.
            // Scale past the viewport and pan within the available margins.
            scale: paintedWidth && paintedHeight
                   ? 1.15 * Math.max(width / paintedWidth, height / paintedHeight) : 1
            x: Math.cos(angle) * progress * Math.min(width * 0.12, (paintedWidth * scale - width) / 2)
            y: Math.sin(angle) * progress * Math.min(height * 0.12, (paintedHeight * scale - height) / 2)

            function reveal() {
                z = 1
                angle = Math.random() * 2 * Math.PI
                progress = -1
                motion.start()
                viewer.visible = true
                dissolve.start()
            }

            onStatusChanged: {
                if (status === Image.Ready) {
                    if (paintedWidth > paintedHeight && paintedHeight > 0) {
                        viewer.advance()
                    } else {
                        // Clear the hidden layer before the hold timer can reveal it.
                        source = ""
                        viewer.acknowledge(-viewer.sequence)
                    }
                }
                if (status === Image.Error) viewer.acknowledge(-viewer.sequence)
            }

            SequentialAnimation {
                id: motion
                loops: Animation.Infinite
                NumberAnimation { target: photo; property: "progress"; from: -1; to: 1; duration: 19000; easing.type: Easing.InOutSine }
                NumberAnimation { target: photo; property: "progress"; from: 1; to: -1; duration: 19000; easing.type: Easing.InOutSine }
            }
            // Keep the outgoing photo opaque underneath, so the background
            // never shows through the middle of a dissolve.
            NumberAnimation {
                id: dissolve
                target: photo
                property: "opacity"
                from: 0
                to: 1
                duration: 2000
                easing.type: Easing.InOutSine
                onStopped: {
                    var previous = layers.itemAt(1 - index)
                    previous.retire()
                    photo.z = 0
                    viewer.acknowledge(viewer.sequence)
                }
            }
            function retire() {
                motion.stop()
                opacity = 0
                source = ""
            }
        }
    }

    Timer { id: hold; interval: 17000; onTriggered: viewer.advance() }
    Timer { interval: 500; triggeredOnStart: true; running: true; repeat: true; onTriggered: viewer.preload() }
}
