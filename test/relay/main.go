// A relay for the tests, like the one Cloudflare runs: it carries a call
// between browsers that can't reach each other. It's a module of its own, so
// the server doesn't depend on any of this.
package main

import (
	"fmt"
	"log"
	"net"

	"github.com/pion/turn/v5"
)

func main() {
	here := net.IPv4(127, 0, 0, 1)
	conn, err := net.ListenUDP("udp4", &net.UDPAddr{IP: here})
	if err != nil {
		log.Fatal(err)
	}
	_, err = turn.NewServer(turn.ServerConfig{
		Realm: "backrow",
		AuthHandler: func(r *turn.RequestAttributes) (string, []byte, bool) {
			return r.Username, turn.GenerateAuthKey(r.Username, r.Realm, "secret"), r.Username == "friend"
		},
		PacketConnConfigs: []turn.PacketConnConfig{{
			PacketConn:            conn,
			RelayAddressGenerator: &turn.RelayAddressGeneratorStatic{RelayAddress: here, Address: here.String()},
		}},
	})
	if err != nil {
		log.Fatal(err)
	}
	fmt.Println(conn.LocalAddr())
	select {}
}
