import { Component, inject, OnInit } from "@angular/core";
import { ActivatedRoute, Router } from "@angular/router";
import { RouteWithRedirectData } from "@core/models";

@Component({
  selector: "app-route-redirect",
  standalone: true,
  template: "",
})
export class RouteRedirectComponent implements OnInit {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);

  ngOnInit(): void {
    const data = this.route.snapshot.data as RouteWithRedirectData;
    const queryParams = { ...this.route.snapshot.queryParams };

    const legacyTab =
      typeof queryParams["tab"] === "string" ? queryParams["tab"] : undefined;
    delete queryParams["tab"];

    let targetCommands = data.redirectCommands;
    if (legacyTab && data.legacyTabMap) {
      const mappedCommands = data.legacyTabMap[legacyTab];
      if (mappedCommands) {
        targetCommands = mappedCommands;
      }
    }

    void this.router.navigate([...targetCommands], {
      queryParams,
      replaceUrl: true,
    });
  }
}
