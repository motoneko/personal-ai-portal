package main

import (
	"encoding/binary"
	"net"
	"sync"
	"time"
)

// Only the authenticated proxy can route a datagram to the private echo
// listener. The client sends a final receipt with its round-trip counters.
// A probe owns its own flow. Do not copy its samples onto unrelated flows.
const firstProbe = 16110
const lanes = 16

type receipt struct {
	Count int `json:"count"`
	Miss  int `json:"miss"`
	RTT   int `json:"rttMs"`
}
type experiment struct {
	mu     sync.Mutex
	addr   string
	nonce  uint64
	began  time.Time
	seen   time.Time
	report *receipt
}

func (x *experiment) process(buf []byte, addr string, now time.Time) bool {
	// QZU1 | random test ID | sequence / 0xff | sent | received | median RTT
	if len(buf) != 17 || string(buf[:4]) != "QZU1" {
		return false
	}
	id := binary.BigEndian.Uint64(buf[4:12])
	x.mu.Lock()
	defer x.mu.Unlock()
	if x.addr == "" || now.Sub(x.seen) > 20*time.Second {
		if buf[12] >= 40 {
			return false
		}
		x.addr = addr
		x.nonce = id
		x.began = now
		x.report = nil
	}
	if x.addr != addr || x.nonce != id {
		return false
	}
	x.seen = now
	if buf[12] == 255 {
		count, recv := int(buf[13]), int(buf[14])
		if count != 40 || recv < 1 || recv > count {
			return false
		}
		x.report = &receipt{count, count - recv, int(binary.BigEndian.Uint16(buf[15:]))}
		return true
	}
	return buf[12] < 40
}
func (x *experiment) read(start, now time.Time) *receipt {
	x.mu.Lock()
	defer x.mu.Unlock()
	if now.Sub(x.seen) > 30*time.Second || start.After(x.began.Add(time.Second)) || x.began.Sub(start) > 10*time.Second {
		return nil
	}
	return x.report
}
func listenProbe(port int, x *experiment) error {
	conn, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1), Port: port})
	if err != nil {
		return err
	}
	go func() {
		defer conn.Close()
		var b [64]byte
		for {
			n, src, e := conn.ReadFromUDP(b[:])
			if e != nil {
				return
			}
			if x.process(b[:n], src.String(), time.Now()) {
				conn.WriteToUDP(b[:n], src)
			}
		}
	}()
	return nil
}
