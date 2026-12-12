package network_test

import (
	"encoding/json"
	"os/exec"
	"reflect"
	"testing"

	"gopkg.in/yaml.v3"
)

// Exercise the Python exporter with Go's YAML parser, not just a JSON parser:
// JSON surrogate-pair escapes for flags are rejected by YAML consumers.
func TestClashSubscriptionYAMLCompatibility(t *testing.T) {
	for _, variant := range []string{"legacy", "extended", "legacy-v4", "extended-v4"} {
		t.Run(variant, func(t *testing.T) {
			output, err := exec.Command("python3", "-c", `
import sys
from test_subscription import SubscriptionTest
from test_extra_protocols import ExtraProtocolsTest
fixture = ExtraProtocolsTest() if sys.argv[1].startswith("extended") else SubscriptionTest()
try:
    fixture.setUp()
    sys.stdout.buffer.write(fixture.profile('clash', '?ipv6=0' if sys.argv[1].endswith('-v4') else '')[0])
finally:
    fixture.doCleanups()
`, variant).Output()
			if err != nil {
				t.Fatalf("generate fixture: %v", err)
			}
			var want, got map[string]any
			if err := json.Unmarshal(output, &want); err != nil {
				t.Fatal(err)
			}
			if err := yaml.Unmarshal(output, &got); err != nil {
				t.Fatalf("Clash YAML import: %v", err)
			}
			// Normalize the parsers' integer/float representations before comparing all
			// nodes, plugin parameters, group references, credentials and routing rules.
			normalized, err := json.Marshal(got)
			if err != nil {
				t.Fatal(err)
			}
			if err := json.Unmarshal(normalized, &got); err != nil {
				t.Fatal(err)
			}
			if !reflect.DeepEqual(want, got) {
				t.Fatal("YAML import changed subscription values")
			}

		})
	}
}
